"""Loopback-only prototype for existing WePocketModel weights and SDK on Windows."""

import argparse
from hmac import compare_digest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
from threading import BoundedSemaphore, Event, Lock, Thread
from time import perf_counter, time
from uuid import uuid4

from wepm_runtime import InputTooLong, load_model, milliseconds


REQUEST_BYTES = 65_536
REQUEST_SECONDS = 180
MAX_OUTPUT = 384
DEV_TOKEN = 'XJ_ON_DEVICE_MODEL_TOKEN'


class RequestError(ValueError):
    def __init__(self, code, status=400):
        self.code = code
        self.status = status


def json_bytes(value):
    return json.dumps(value, ensure_ascii=True, separators=(',', ':'), allow_nan=False).encode('ascii')


def log(event, **data):
    print(json_bytes({'event': event, **data}).decode('ascii'), flush=True)


def require_text(value, limit):
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise RequestError('invalid_text')
    return value


def chat_messages(body):
    choice = body.get('tool_choice')
    if choice is not None and choice not in ('auto', 'none'):
        raise RequestError('unsupported_parameter')
    raw = body.get('messages')
    if not isinstance(raw, list) or not 1 <= len(raw) <= 64:
        raise RequestError('invalid_messages')
    messages = []
    for entry in raw:
        if not isinstance(entry, dict) or entry.get('role') not in ('system', 'developer', 'user', 'assistant') or entry.get('tool_calls'):
            raise RequestError('unsupported_message')
        role = 'system' if entry['role'] == 'developer' else entry['role']
        content = entry.get('content')
        if isinstance(content, list):
            if any(not isinstance(part, dict) or part.get('type') != 'text' for part in content):
                raise RequestError('unsupported_message')
            content = ''.join(require_text(part.get('text'), REQUEST_BYTES) for part in content)
        messages.append({'role': role, 'content': require_text(content, REQUEST_BYTES)})
    return messages


class ModelServer(ThreadingHTTPServer):
    def __init__(self, options, token):
        super().__init__(('127.0.0.1', options.port), ModelHandler)
        self.token = 'Bearer ' + token
        self.options = options
        self.ready = Event()
        self.admission = BoundedSemaphore(8)
        self.compute = Lock()
        self.model = None
        self.load_ms = None

    def describe(self):
        return {'modelId': self.options.model, 'backend': self.options.backend, 'ready': self.model is not None,
                'contextWindow': self.options.context, 'maxInputTokens': self.options.max_input,
                'maxOutputTokens': MAX_OUTPUT, 'loadMs': self.load_ms}


class ModelHandler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def setup(self):
        super().setup()
        self.connection.settimeout(10)

    def log_message(self, _format, *_args):
        pass

    def _authorized(self):
        token = self.headers.get('Authorization', '')
        return (self.headers.get('Host') == f'127.0.0.1:{self.server.server_port}' and token.isascii()
                and compare_digest(token, self.server.token))

    def _headers(self, status, content_type, length=None):
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Connection', 'close')
        if hasattr(self, 'request_id'):
            self.send_header('x-request-id', self.request_id)
        if length is not None:
            self.send_header('Content-Length', str(length))
        self.end_headers()
        self.close_connection = True

    def _reply(self, status, value):
        data = json_bytes(value)
        self._headers(status, 'application/json', len(data))
        self.wfile.write(data)

    def _sse(self, value):
        data = b'[DONE]' if value is None else json_bytes(value)
        self.wfile.write(b'data: ' + data + b'\n\n')
        self.wfile.flush()

    def _error(self, status, code):
        value = {'error': {'message': code, 'type': 'local_model_error', 'code': code}}
        if getattr(self, 'streaming', False):
            self._sse(value)
        else:
            self._reply(status, value)

    def do_GET(self):
        if not self._authorized():
            self._error(401, 'authentication')
        elif self.path == '/v1/xunjie/models':
            self._reply(200, {'object': 'list', 'data': [{'id': self.server.options.model, 'object': 'model',
                                                         'created': 0, 'owned_by': 'device'}]})
        elif self.path == '/v1/xunjie/status':
            self._reply(200, self.server.describe())
        else:
            self._error(404, 'missing')

    def _body(self):
        size = self.headers.get('Content-Length', '')
        if not size.isascii() or not size.isdecimal() or len(size) > 6 or not 0 < int(size) <= REQUEST_BYTES:
            raise RequestError('invalid_body_size', 413)
        value = json.loads(self.rfile.read(int(size)).decode('utf8'))
        if not isinstance(value, dict):
            raise RequestError('invalid_body')
        return value

    def do_POST(self):
        self.request_id = str(uuid4())
        self.streaming = False
        self.started = perf_counter()
        if not self._authorized():
            self._error(401, 'authentication')
            return
        kinds = {'/v1/xunjie/chat/completions': 'generate', '/v1/xunjie/decide': 'decide', '/v1/xunjie/embed': 'embed'}
        kind = kinds.get(self.path)
        if kind is None:
            self._error(404, 'missing')
            return
        if not self.server.admission.acquire(blocking=False):
            self._error(429, 'queue_full')
            return
        metric = {'requestId': self.request_id, 'modelId': self.server.options.model, 'kind': kind,
                  'acceptedUnixMs': round(time() * 1000)}
        acquired = False
        try:
            body = self._body()
            if kind == 'generate':
                if body.get('model') != self.server.options.model:
                    raise RequestError('model_not_found', 404)
                messages = chat_messages(body)
                limit = body.get('max_tokens', body.get('max_completion_tokens', MAX_OUTPUT))
                if type(limit) is not int or not 1 <= limit <= MAX_OUTPUT or body.get('stream', True) is not True:
                    raise RequestError('unsupported_parameter')
            remain = lambda: max(0, self.started + REQUEST_SECONDS - perf_counter())
            if not self.server.ready.wait(remain()) or self.server.model is None:
                raise RequestError('model_unavailable', 503)
            acquired = self.server.compute.acquire(timeout=remain())
            if not acquired or remain() == 0:
                raise TimeoutError()
            started = perf_counter()
            metric['queueMs'] = milliseconds(self.started)
            model = self.server.model
            if model.gpu:
                model.torch.cuda.reset_peak_memory_stats()
            if kind == 'generate':
                self._generate(model, messages, limit, started, remain, metric)
            else:
                result = self._head(model, kind, body)
                if remain() == 0:
                    raise TimeoutError()
                metric.update(inputTokens=result['inputTokens'], stop='completed')
                self._reply(200, {'modelId': self.server.options.model, 'modelMs': milliseconds(started), **result})
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            metric['stop'] = 'disconnected'
        except (RequestError, InputTooLong, TimeoutError, ValueError) as error:
            code, status = 'invalid_body', 400
            if isinstance(error, RequestError):
                code, status = error.code, error.status
            elif isinstance(error, InputTooLong):
                metric['inputTokens'] = error.args[0]
                code = 'context_length_exceeded'
            elif isinstance(error, TimeoutError):
                code, status = 'timeout', 504
            self._failure(metric, code, status)
        except Exception as error:
            model = self.server.model
            is_oom = model is not None and isinstance(error, model.torch.OutOfMemoryError)
            self._failure(metric, 'out_of_memory' if is_oom else 'inference_failed', 503)
        finally:
            try:
                if acquired:
                    metric['modelMs'] = milliseconds(started) if 'queueMs' in metric else None
                    try:
                        metric.update(self.server.model.memory())
                    finally:
                        self.server.compute.release()
            finally:
                self.server.admission.release()
            log('request', totalMs=milliseconds(self.started), **metric)

    def _failure(self, metric, code, status):
        metric['stop'] = code
        try:
            self._error(status, code)
        except (ConnectionError, TimeoutError):
            pass

    def _head(self, model, kind, body):
        if kind == 'embed':
            return model.embed(require_text(body.get('text'), 16_384))
        raw = body.get('criteria')
        if not isinstance(raw, dict) or raw.keys() != {'local', 'cloud'}:
            raise RequestError('invalid_criteria')
        criteria = {key: require_text(raw[key], 2_048) for key in ('local', 'cloud')}
        return model.decide(require_text(body.get('state'), 8_192), require_text(body.get('instructions'), 2_048), criteria)

    def _generate(self, model, messages, limit, started, remain, metric):
        base = {'id': self.request_id, 'object': 'chat.completion.chunk', 'created': int(time()),
                'model': self.server.options.model}

        def frame(content, finish=None):
            if not self.streaming:
                self._headers(200, 'text/event-stream; charset=utf-8')
                self.streaming = True
                content = {'role': 'assistant', **content}
            self._sse({**base, 'choices': [{'index': 0, 'delta': content, 'finish_reason': finish}]})

        def first():
            metric['firstTokenMs'] = milliseconds(started)
            log('first-token', requestId=self.request_id)

        def delta(text):
            if text:
                if 'firstTextMs' not in metric:
                    metric['firstTextMs'] = milliseconds(started)
                frame({'content': text})

        result = model.generate(messages, limit, first, delta, lambda: remain() == 0)
        metric.update(result)
        frame({}, 'stop' if result['stop'] == 'stop' else 'length')
        self._sse({**base, 'choices': [], 'usage': {'prompt_tokens': result['inputTokens'],
                  'completion_tokens': result['outputTokens'], 'total_tokens': result['inputTokens'] + result['outputTokens']}})
        self._sse(None)


def watch_parent(pid):
    import ctypes
    from ctypes import wintypes
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.WaitForSingleObject.argtypes = (wintypes.HANDLE, wintypes.DWORD)
    kernel.WaitForSingleObject.restype = wintypes.DWORD
    kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
    if pid != os.getppid():
        raise ValueError('Expected the product host as the direct parent')
    handle = kernel.OpenProcess(0x00100000, False, pid)  # SYNCHRONIZE
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())

    def wait():
        kernel.WaitForSingleObject(handle, 0xFFFFFFFF)
        kernel.CloseHandle(handle)
        os._exit(0)

    Thread(target=wait, daemon=True).start()


def main():
    started = perf_counter()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--backend', choices=('cuda', 'gguf'), required=True)
    parser.add_argument('--model', choices=('wepocketmodel-2b', 'wepocketmodel-4b'), required=True)
    parser.add_argument('--weights', type=Path, required=True)
    parser.add_argument('--sdk', type=Path, required=True)
    parser.add_argument('--dll', type=Path)
    parser.add_argument('--context', type=int)
    parser.add_argument('--max-input', type=int)
    parser.add_argument('--threads', type=int, default=12)
    parser.add_argument('--port', type=int, default=0)
    parser.add_argument('--parent-pid', type=int, help='exit when the owning Windows product host terminates')
    options = parser.parse_args()
    if os.name != 'nt' or not options.sdk.is_dir() or not options.weights.is_dir():
        parser.error('requires the existing Windows SDK and model weight directories')
    if options.backend == 'gguf' and (not options.dll or not options.dll.is_file()):
        parser.error('GGUF requires the existing WePM runtime DLL')
    small_window = options.backend == 'cuda' and options.model == 'wepocketmodel-4b'
    options.context = options.context if options.context is not None else 4096 if small_window else 8192
    options.max_input = options.max_input if options.max_input is not None else 3072 if small_window else 5632
    if not 1 <= options.max_input <= options.context - MAX_OUTPUT or not 1 <= options.threads <= 64:
        parser.error('invalid token or thread budget')
    token = os.environ.get(DEV_TOKEN, '')
    if not re.fullmatch(r'[A-Za-z0-9_-]{24,128}', token):
        parser.error(f'{DEV_TOKEN} must contain a local bearer credential')
    if options.parent_pid is not None:
        watch_parent(options.parent_pid)
    server = ModelServer(options, token)
    listener = Thread(target=server.serve_forever, daemon=True)
    listener.start()
    log('listening', port=server.server_port, modelId=options.model)
    try:
        server.model = load_model(options)
        server.load_ms = milliseconds(started)
        server.ready.set()
        log('ready', **server.describe())
        listener.join()
    except KeyboardInterrupt:
        pass
    finally:
        server.ready.set()
        server.shutdown()
        server.server_close()
        if server.model is not None:
            with server.compute:
                server.model.close()


if __name__ == '__main__':
    main()
