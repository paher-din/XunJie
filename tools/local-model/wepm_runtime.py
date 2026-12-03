"""Load an existing WePocketModel installation and stream text from both backends."""

import ctypes
import os
import re
import sys
from pathlib import Path
from time import perf_counter


class InputTooLong(ValueError):
    pass


class AnswerText:
    """Suppress reasoning tags and their contents even across decoded token boundaries."""

    tags = ('<think>', '</think>')
    pattern = re.compile(r'</?think>', re.IGNORECASE)

    def __init__(self):
        self.pending = ''
        self.depth = 0
        self.started = False

    def feed(self, chunk, *, final=False):
        text, self.pending = self.pending + chunk, ''
        start = text.rfind('<')
        if start >= 0 and not final:
            tail = text[start:].lower()
            if any(tag.startswith(tail) and tag != tail for tag in self.tags):
                self.pending, text = text[start:], text[:start]
        visible, offset = [], 0
        for match in self.pattern.finditer(text):
            if self.depth == 0:
                visible.append(text[offset:match.start()])
            self.depth = max(0, self.depth + (1 if match.group().lower() == '<think>' else -1))
            offset = match.end()
        if self.depth == 0:
            visible.append(text[offset:])
        answer = ''.join(visible)
        if not self.started:
            answer = answer.lstrip()
            self.started = bool(answer)
        return answer


def repeated_suffix(tokens):
    for period in range(1, 9):
        repeats = (63 // period) + 1
        size = repeats * period
        if len(tokens) >= size and tokens[-size:] == tokens[-period:] * repeats:
            return True
    return False


def load_model(options):
    os.environ.update(HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1', HF_DEACTIVATE_ASYNC_LOAD='1',
                      HF_ENABLE_PARALLEL_LOADING='false')
    dll_handle = None
    gpu = options.backend == 'cuda'
    if not gpu:
        dll = options.dll.parent.resolve()
        os.environ['CUDA_VISIBLE_DEVICES'] = ''
        os.environ['PATH'] = str(dll) + os.pathsep + os.environ['PATH']
        dll_handle = os.add_dll_directory(str(dll))
    sys.path.insert(0, str(options.sdk.resolve()))
    import torch
    torch.set_num_threads(options.threads)
    torch.set_num_interop_threads(1)
    if gpu:
        from runtime import UniModelTransformers
        if not torch.cuda.is_available() or not torch.cuda.is_bf16_supported(including_emulation=False):
            raise RuntimeError('CUDA BF16 unavailable')
        model = UniModelTransformers(options.weights, device='cuda:0')
        torch.cuda.synchronize()
    else:
        from gguf_runtime import UniModelGGUF
        model = UniModelGGUF(options.weights, variant='q4', library=options.dll.resolve(),
                             threads=options.threads, context_size=options.context)
    return ResidentModel(model, torch, gpu, dll_handle, options.context, options.max_input)


class ResidentModel:
    def __init__(self, model, torch, gpu, dll_handle, context, max_input):
        self.model = model
        self.torch = torch
        self.gpu = gpu
        self.dll_handle = dll_handle
        self.context = context
        self.max_input = max_input
        self.processor = model.processor

    def close(self):
        if self.dll_handle is not None:
            self.model.close()
            self.dll_handle.close()

    def _encode(self, messages, *, generation):
        rendered = self.processor.apply_chat_template(messages, tokenize=False,
                                                      add_generation_prompt=generation, enable_thinking=False)
        return self.processor(text=[rendered], images=None, return_tensors='pt')['input_ids']

    def _check_input(self, count, output=0):
        if count > self.max_input or count + output > self.context:
            raise InputTooLong(count)

    def _check_head_text(self, text):
        self._check_input(self._encode([{'role': 'user', 'content': text}], generation=False).shape[1] + 1)

    def embed(self, text):
        self._check_head_text(text)
        result = self.model.embed([{'type': 'text', 'text': text}], dims=[1024])
        return {'vector': result['embeddings']['1024'], 'inputTokens': result['input']['input_tokens']}

    def decide(self, state, instructions, criteria):
        request = {'state': state, 'questions': {'q': {'type': 'choice', 'instructions': instructions, 'criteria': criteria}}}
        protocol = self.model.contracts.decision_protocol
        self._check_head_text(protocol.render_input(protocol.request_input(request))[0])
        result = self.model.decide(request)
        return {'scores': result['answers']['q']['probabilities'], 'inputTokens': result['input']['input_tokens']}

    def _cpu_tokens(self, ids, embeddings, positions):
        native = self.model.native
        logits = native.evaluate(embeddings, positions, reset=True, hidden=False)
        next_position = ids.shape[1]
        while True:
            token = int(logits.argmax())
            yield token
            pos = self.torch.full((4, 1, 1), next_position, dtype=self.torch.long)
            inputs = self.model._token_embeddings(self.torch.tensor([[token]], device=self.model.device))
            logits = native.evaluate(inputs, pos, reset=False, hidden=False)
            next_position += 1

    def _cuda_tokens(self, ids, embeddings, positions):
        language = self.model.model.model.language_model
        layer = self.model.model.lm_head
        result = language(inputs_embeds=embeddings, position_ids=positions, use_cache=True, return_dict=True)
        next_position = ids.shape[1]
        while True:
            logits = layer(result.last_hidden_state[:, -1:, :])[:, -1, :].float()
            if not self.torch.isfinite(logits).all():
                raise ValueError('nonfinite generation logits')
            token = logits.argmax(dim=-1)
            yield int(token[0])
            pos = self.torch.full((4, 1, 1), next_position, dtype=self.torch.long, device=self.model.device)
            result = language(input_ids=token[:, None], position_ids=pos, past_key_values=result.past_key_values,
                              use_cache=True, return_dict=True)
            next_position += 1

    def generate(self, messages, limit, first_token, delta, expired):
        from tokenizers.decoders import DecodeStream
        tokenizer = self.processor.tokenizer.backend_tokenizer
        decoder = DecodeStream(skip_special_tokens=True)
        visible = AnswerText()
        output = []
        with self.torch.inference_mode():
            ids = self._encode(messages, generation=True)
            count = ids.shape[1]
            self._check_input(count, limit)
            if expired():
                raise TimeoutError()
            ids = ids.to(self.model.device)
            # Text-only prompts use the same position on all four RoPE axes.
            positions = self.torch.arange(count, device=ids.device).view(1, 1, -1).expand(4, 1, -1).contiguous()
            embeddings = self.model._token_embeddings(ids)
            decode = self._cuda_tokens if self.gpu else self._cpu_tokens
            stop = self.model._stop_token_ids()
            tokens = decode(ids, embeddings, positions)
            finish = 'length'
            try:
                for token in tokens:
                    if expired():
                        raise TimeoutError()
                    if not output:
                        first_token()
                    output.append(token)
                    if token in stop:
                        finish = 'stop'
                        break
                    piece = decoder.step(tokenizer, token)
                    if piece:
                        delta(visible.feed(piece))
                    if repeated_suffix(output):
                        finish = 'repetition'
                        break
                    if len(output) >= limit:
                        break
            finally:
                tokens.close()
            if finish == 'stop':
                delta(visible.feed('', final=True))
        return {'inputTokens': count, 'outputTokens': len(output), 'stop': finish}

    def memory(self):
        from ctypes import wintypes

        class ProcessMemory(ctypes.Structure):
            _fields_ = [('size', wintypes.DWORD), ('faults', wintypes.DWORD)] + [
                (name, ctypes.c_size_t) for name in ('peak', 'working', 'pool1', 'pool2', 'pool3', 'pool4',
                                                     'commit', 'peakCommit', 'private')]

        counters = ProcessMemory()
        counters.size = ctypes.sizeof(counters)
        current = ctypes.windll.kernel32.GetCurrentProcess
        current.restype = wintypes.HANDLE
        read = ctypes.windll.psapi.GetProcessMemoryInfo
        read.argtypes = (wintypes.HANDLE, ctypes.POINTER(ProcessMemory), wintypes.DWORD)
        stats = {}
        if read(current(), ctypes.byref(counters), counters.size):
            stats['peakProcessWorkingSetBytes'] = counters.peak
        if self.gpu:
            stats['peakGpuAllocatedBytes'] = self.torch.cuda.max_memory_allocated()
        return stats


def milliseconds(start):
    return round((perf_counter() - start) * 1000, 3)
