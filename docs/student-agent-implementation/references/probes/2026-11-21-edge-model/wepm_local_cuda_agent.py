"""Serve the WePM test dashboard with the installed BF16 CUDA model."""

import argparse
import json
import os
from pathlib import Path
import re
import sys
import threading
import time

import psutil

from wepm_corpus import prepare_index, publish_pages


PORT = 18769
MAX_TOKENS = 512


def model_layout(root):
    return root / "weights", root / "runtime" / "inference"


def request_content(request):
    if request.get("content"):
        return request["content"]
    content = []
    if request.get("image"):
        content.append({"type": "image", "path": request["image"]})
    if request.get("prompt"):
        content.append({"type": "text", "text": request["prompt"]})
    if not content:
        raise ValueError("A prompt or image is required")
    return content


def emit(value):
    print(json.dumps(value, ensure_ascii=False, allow_nan=False), flush=True)


def watch_parent(parent):
    while psutil.pid_exists(parent):
        time.sleep(3)
    os._exit(0)


def resident(model_root, min_free_gib):
    from queue import Queue
    from wepm_stream import GenerationCancelled, InputTooLong, count_text_tokens, generate

    weights, inference = model_layout(model_root)
    sys.path.insert(0, str(inference))
    import torch
    from runtime import UniModelTransformers

    threads = int(os.environ.get("WEPM_THREADS", "12"))
    torch.set_num_threads(threads)
    torch.set_num_interop_threads(1)
    threading.Thread(target=watch_parent, args=(os.getppid(),), daemon=True).start()
    emit({"type": "boot", "pid": os.getpid(), "threads": threads})
    started = time.monotonic()
    try:
        model = UniModelTransformers(weights, device="cuda:0", min_free_gib=min_free_gib)
        if model.device.type != "cuda" or model.dtype != torch.bfloat16:
            raise RuntimeError("Expected the local CUDA BF16 model")
        loaded = time.monotonic()
        emit({"type": "loaded"})
        idle = json.loads(sys.stdin.readline())["warmup"]
        warm_started = time.monotonic()
        if idle:
            model.generate([{"type": "text", "text": "你好"}], max_new_tokens=1)
            torch.cuda.synchronize(model.device)
    except Exception as exc:
        emit({"type": "fatal", "error": str(exc)})
        return
    emit({"type": "ready", "load_seconds": round(loaded - started, 2),
          "warmup_seconds": round(time.monotonic() - warm_started, 2) if idle else 0,
          "warmup_mode": "idle" if idle else "request",
          "rss_mb": round(psutil.Process().memory_info().rss / 2**20, 1),
          "threads": threads, "device": str(model.device), "dtype": str(model.dtype)})

    incoming = Queue()
    cancellation = {}
    lock = threading.Lock()

    def read_requests():
        try:
            for line in sys.stdin:
                try:
                    request = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if not isinstance(request, dict):
                    continue
                request_id = request.get("id")
                if request_id is not None and not isinstance(request_id, (str, int)):
                    continue
                with lock:
                    if request.get("task") == "cancel":
                        event = cancellation.get(request_id)
                        if event:
                            event.set()
                        continue
                    if request_id in cancellation:
                        continue
                    event = threading.Event()
                    cancellation[request_id] = event
                incoming.put((request, event))
        finally:
            incoming.put(None)

    threading.Thread(target=read_requests, daemon=True).start()
    while (item := incoming.get()) is not None:
        request, event = item
        started = time.monotonic()
        task = request.get("task")
        result = {"id": request.get("id"), "task": task}
        try:
            if event.is_set():
                raise GenerationCancelled("Request cancelled")
            if task == "count":
                output = {"input_tokens": count_text_tokens(model, request_content(request))}
            elif task == "embed":
                output = model.embed(request_content(request), dims=request.get("dims") or [1024])
            elif task == "generate":
                def progress(kind, **values):
                    if request.get("stream") and not event.is_set():
                        emit({"type": kind, "id": request.get("id"), **values})

                output = generate(model, request_content(request), int(request["max_new_tokens"]),
                                  min(3072, int(request.get("max_input_tokens", 3072))),
                                  cancelled=event.is_set,
                                  first_token=lambda seconds: progress("first_token", seconds=seconds),
                                  delta=lambda text: progress("delta", text=text))
            elif task == "decision":
                output = model.decide(request["request"], request.get("images") or ())
            elif task == "ping":
                output = {"pong": True, "device": str(model.device), "dtype": str(model.dtype)}
            else:
                raise ValueError(f"Unknown model task: {task}")
            if event.is_set():
                raise GenerationCancelled("Request cancelled")
            result.update(ok=True, result=output, elapsed=round(time.monotonic() - started, 3))
        except GenerationCancelled as exc:
            result.update(ok=False, code="cancelled", error=str(exc))
        except InputTooLong as exc:
            result.update(ok=False, code="input_too_long", error=str(exc))
        except Exception as exc:
            result.update(ok=False, error=str(exc))
        with lock:
            if event.is_set():
                result = {"id": request.get("id"), "task": task, "ok": False,
                          "code": "cancelled", "error": "Request cancelled"}
            cancellation.pop(request.get("id"), None)
        emit(result)


def local_pages(source, photos):
    agent = (source / "agent.html").read_bytes().decode("utf-8")
    agent = agent.replace("4B / Q4", "4B / BF16 · CUDA")
    dashboard = (source / "index.html").read_bytes().decode("utf-8")
    dashboard = (dashboard.replace("Q4_K_M", "BF16")
                 .replace("原生 GGUF 语言主干 + CPU 视觉与任务头", "Transformers · 本机 CUDA")
                 .replace("CPU · 12 线程", "本机 RTX 5070 Ti")
                 .replace("2048 token（约 2 分钟）", f"{MAX_TOKENS} token"))
    dashboard, count = re.subn(r'(<input id="imagePath" value=")[^"]*(")',
                               lambda match: match[1] + str(photos / "I-K43-B02.png") + match[2],
                               dashboard)
    if count != 1:
        raise ValueError("The dashboard's image field has changed")
    return {"agent.html": agent, "index.html": dashboard}


def serve(model_root, work, min_free_gib, corpus=None, port=PORT):
    weights, inference = model_layout(model_root)
    import wepm_dashboard as dashboard
    source = Path(__file__).resolve().parent
    dashboard.VENV_PY = Path(sys.executable)
    dashboard.INFER_DIR = dashboard.RUNTIME_DIR = inference
    dashboard.MODEL_DIR = weights
    dashboard.RUNS_DIR = work / "runs"
    dashboard.AGENT_DIR = work / "agent"
    dashboard.INDEX_FILE = dashboard.AGENT_DIR / "index.json"
    dashboard.AGENT_PAGE = work / "agent.html"
    dashboard.INDEX_PAGE = work / "index.html"
    dashboard.PORT = port
    dashboard.MAX_NEW_TOKENS = MAX_TOKENS
    dashboard.AGENT_MAX_TOKENS = 256

    def readiness():
        return {"model_language": (weights / "model.safetensors.index.json").is_file(),
                "model_vision": (weights / "unimodel_aux.safetensors").is_file(),
                "runtime": (inference / "runtime.py").is_file()}

    dashboard.readiness = readiness
    prepare_index(dashboard, corpus or work / "source" / "corpus.sqlite")
    publish_pages(work, local_pages(source, dashboard.AGENT_DIR / "photos"))
    # The original controller starts the worker and keeps its HTTP and UI logic.
    os.environ["WEPM_LOCAL_CUDA_WORKER_ROOT"] = str(model_root)
    os.environ["WEPM_LOCAL_CUDA_WORKER_MIN_FREE"] = str(min_free_gib)
    dashboard.RESIDENT_SCRIPT = Path(__file__).resolve()
    dashboard.main()


def main():
    worker_root = os.environ.get("WEPM_LOCAL_CUDA_WORKER_ROOT")
    if worker_root:
        resident(Path(worker_root), float(os.environ["WEPM_LOCAL_CUDA_WORKER_MIN_FREE"]))
        return
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model-root", type=Path, required=True)
    parser.add_argument("--work", type=Path, required=True)
    parser.add_argument("--min-free-gib", type=float, default=9.5)
    parser.add_argument("--corpus", type=Path, help="Frozen learning corpus for a new workspace")
    parser.add_argument("--port", type=int, default=PORT)
    args = parser.parse_args()
    os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", PYTHONDONTWRITEBYTECODE="1")
    serve(args.model_root.resolve(), args.work.resolve(), args.min_free_gib, args.corpus, args.port)


if __name__ == "__main__":
    main()
