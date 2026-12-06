"""Local WePM dashboard + Personal Agent. Model loaded once in a resident process."""

import json
import os
import queue
import subprocess
import threading
import time
import urllib.parse
from collections import deque
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import psutil
import numpy as np
from wepm_jobs import ModelGate, ProfileJobs
from wepm_evidence import assemble_evidence, exact_lookup, rank_candidates, select_candidates

BASE = Path(r"D:\localmodel")
VENV_PY = BASE / ".venv" / "Scripts" / "python.exe"
RESIDENT_SCRIPT = BASE / "dashboard" / "resident.py"
INFER_DIR = BASE / "WePocketModel" / "inference"
MODEL_DIR = BASE / "models" / "WePocketModel1.0-4B-GGUF-q4"
RUNTIME_DIR = BASE / "runtime" / "bin"
RUNS_DIR = BASE / "runs"
AGENT_DIR = BASE / "agent"
INDEX_FILE = AGENT_DIR / "index.json"
INDEX_PAGE = BASE / "dashboard" / "index.html"
AGENT_PAGE = BASE / "dashboard" / "agent.html"
HOST = "127.0.0.1"
PORT = 8765
MAX_SAMPLES = 120
SAMPLE_SECONDS = 2.0
MAX_NEW_TOKENS = 2048
THREADS = 12
TIMEOUT = 1500
AGENT_TOP_K = 6
AGENT_DIM = 1024
AGENT_MAX_TOKENS = 800

LOCK = threading.Lock()
JOBS = queue.Queue()
SAMPLE_LOCK = threading.Lock()
SAMPLES = deque(maxlen=MAX_SAMPLES)
CURRENT = {"proc": None, "stdin": None}
STREAM_LOCK = threading.Lock()
PENDING_LOCK = threading.Lock()
PENDING = {}
REQUEST_SEQ = [0]
READY_EVENT = threading.Event()
MODEL_GATE = ModelGate()
INDEX_LOCK = threading.Lock()

RESIDENT = {
    "status": "stopped", "pid": None, "load_seconds": None, "rss_mb": 0.0,
    "error": None, "requests": 0, "restarts": 0,
}
STATE = {
    "boot": time.time(), "job_id": 0,
    "job": {"status": "idle", "kind": None, "task": None, "id": None, "started": None, "elapsed": 0, "error": None},
    "last": None, "history": [], "logs": [],
}
INDEX = {"items": [], "built": None, "building": False, "error": None}


def log(message, level="info"):
    entry = {"ts": time.time(), "time": datetime.now().strftime("%H:%M:%S"), "level": level, "msg": message}
    with LOCK:
        STATE["logs"].append(entry)
        del STATE["logs"][:-200]
    print(f"[{entry['time']}] {level.upper()} {message}", flush=True)


def readiness():
    return {
        "model_language": (MODEL_DIR / "language-Q4_K_M.gguf").is_file(),
        "model_vision": (MODEL_DIR / "multimodal-BF16.gguf").is_file(),
        "runtime": (RUNTIME_DIR / "wepm_gguf.dll").is_file(),
    }


def child_rss_mb():
    proc = CURRENT.get("proc")
    if proc is None:
        return 0.0
    try:
        total = proc.memory_info().rss
        for child in proc.children(recursive=True):
            try:
                total += child.memory_info().rss
            except psutil.Error:
                pass
        return round(total / 1048576, 1)
    except psutil.Error:
        return 0.0


def resident_reader(proc):
    for line in proc.stdout:
        line = line.strip()
        if not line:
            continue
        try:
            message = json.loads(line)
        except json.JSONDecodeError:
            log(f"resident: {line[:160]}")
            continue
        kind = message.get("type")
        if kind == "boot":
            RESIDENT["pid"] = message.get("pid")
        elif kind == "loaded":
            with PENDING_LOCK:
                idle = not PENDING
            try:
                send_worker({"warmup": idle})
            except (OSError, RuntimeError):
                break
        elif kind == "ready":
            with LOCK:
                RESIDENT.update(status="ready", load_seconds=message.get("load_seconds"),
                                warmup_seconds=message.get("warmup_seconds"),
                                warmup_mode=message.get("warmup_mode"),
                                rss_mb=message.get("rss_mb") or 0.0, error=None)
            READY_EVENT.set()
            log(f"模型常驻就绪：加载 {message.get('load_seconds')}s，占用 {message.get('rss_mb')}MB")
        elif kind == "fatal":
            with LOCK:
                RESIDENT.update(status="error", error=message.get("error"))
            log(f"模型加载失败：{message.get('error')}", "error")
        else:
            with PENDING_LOCK:
                waiter = PENDING.get(message.get("id"))
            if waiter is not None:
                waiter.put(message)
    with STREAM_LOCK:
        READY_EVENT.clear()
        with LOCK:
            RESIDENT.update(status="stopped", pid=None)
        with PENDING_LOCK:
            for waiter in PENDING.values():
                waiter.put({"ok": False, "error": "模型进程已退出"})
        CURRENT.update(proc=None, stdin=None)



def resident_start():
    with STREAM_LOCK:
        if CURRENT.get("stdin") is not None:
            return
        env = os.environ.copy()
        env["PATH"] = os.pathsep.join((str(VENV_PY.parent), str(RUNTIME_DIR), env.get("PATH", "")))
        env["WEPM_GGUF_BIN"] = str(RUNTIME_DIR)
        env["WEPM_INFER_DIR"] = str(INFER_DIR)
        env["WEPM_THREADS"] = str(THREADS)
        env["PYTHONIOENCODING"] = "utf-8"
        proc = subprocess.Popen(
            [str(VENV_PY), "-u", str(RESIDENT_SCRIPT)], cwd=str(INFER_DIR), env=env,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            text=True, encoding="utf-8", errors="replace", bufsize=1,
        )
        with LOCK:
            RESIDENT.update(status="loading", pid=proc.pid, load_seconds=None, warmup_seconds=None, warmup_mode=None,
                            restarts=RESIDENT["restarts"] + 1, error=None)
        CURRENT["proc"] = psutil.Process(proc.pid)
        CURRENT["stdin"] = proc.stdin
        threading.Thread(target=resident_reader, args=(proc,), daemon=True).start()
        log("开始加载并预热本地模型")


def send_worker(message):
    with STREAM_LOCK:
        stdin = CURRENT.get("stdin")
        if stdin is None:
            raise RuntimeError("模型进程不可用")
        stdin.write(json.dumps(message, ensure_ascii=False) + "\n")
        stdin.flush()


def resident_call(task, payload, timeout=300, *, on_delta=None, on_first_token=None, cancel_event=None, first_deadline=None):
    deadline = time.monotonic() + timeout
    resident_start()
    with LOCK:
        REQUEST_SEQ[0] += 1
        request_id = f"r{REQUEST_SEQ[0]}"
    waiter = queue.Queue()
    with PENDING_LOCK:
        PENDING[request_id] = waiter
    sent = False
    try:
        while not READY_EVENT.wait(0.2):
            if cancel_event is not None and cancel_event.is_set():
                raise RuntimeError("任务已取消")
            if not CURRENT.get("stdin") or RESIDENT.get("error") or time.monotonic() >= min(deadline, first_deadline or deadline):
                raise RuntimeError(f"模型加载失败：{RESIDENT.get('error') or '超时'}")
        send_worker({**payload, "id": request_id, "task": task})
        sent = True
        while True:
            if cancel_event is not None and cancel_event.is_set():
                raise RuntimeError("任务已取消")
            remaining = min(deadline, first_deadline or deadline) - time.monotonic()
            if remaining <= 0:
                raise TimeoutError(f"{task} 超时")
            try:
                reply = waiter.get(timeout=min(remaining, 0.2) if cancel_event is not None else remaining)
            except queue.Empty:
                continue
            kind = reply.get("type")
            if kind == "delta":
                if on_delta:
                    on_delta(reply["text"])
                if reply["text"].strip():
                    first_deadline = None
            elif kind == "first_token":
                if on_first_token:
                    on_first_token()
            else:
                break
    except Exception:
        if sent and task == "generate" and CURRENT.get("stdin"):
            send_worker({"task": "cancel", "id": request_id})
        raise
    finally:
        with PENDING_LOCK:
            PENDING.pop(request_id, None)
    if not reply.get("ok"):
        raise RuntimeError(reply.get("error") or "推理失败")
    with LOCK:
        RESIDENT["requests"] += 1
    return reply["result"]


def count_tokens(prompt, first_deadline=None):
    return resident_call("count", {"prompt": prompt}, first_deadline=first_deadline)["input_tokens"]


def generate_profile(prompt, max_new_tokens, on_first_token, cancel_event):
    return resident_call("generate", {"prompt": prompt, "stream": True, "max_input_tokens": 2048,
                                      "max_new_tokens": max_new_tokens}, on_first_token=on_first_token,
                         cancel_event=cancel_event)


PROFILE_JOBS = ProfileJobs(MODEL_GATE, generate_profile, count_tokens)


def sampler():
    psutil.cpu_percent(interval=None)
    time.sleep(1)
    while True:
        with SAMPLE_LOCK:
            SAMPLES.append({"ts": time.time(), "cpu": round(psutil.cpu_percent(interval=None), 1),
                            "mem": round(psutil.virtual_memory().percent, 1)})
        with LOCK:
            RESIDENT["rss_mb"] = child_rss_mb()
        time.sleep(SAMPLE_SECONDS - 0.2)


def snapshot():
    mem = psutil.virtual_memory()
    disk = psutil.disk_usage("D:\\")
    with SAMPLE_LOCK:
        samples = list(SAMPLES)
    with LOCK:
        job = dict(STATE["job"])
        last = STATE["last"]
        history = list(STATE["history"])
        logs = list(STATE["logs"])
        resident = dict(RESIDENT)
    if job["status"] == "running" and job.get("started"):
        job["elapsed"] = round(time.time() - job["started"], 1)
    with INDEX_LOCK:
        index = {"count": len(INDEX["items"]), "built": INDEX["built"], "building": INDEX["building"], "error": INDEX["error"]}
    return {
        "now": time.time(), "boot": STATE["boot"],
        "sys": {
            "cpu": samples[-1]["cpu"] if samples else 0.0,
            "cores": psutil.cpu_count(logical=True),
            "threads": THREADS,
            "mem_pct": round(mem.percent, 1),
            "mem_used_gb": round(mem.used / 1073741824, 2),
            "mem_total_gb": round(mem.total / 1073741824, 2),
            "disk_free_gb": round(disk.free / 1073741824, 1),
            "child_rss_mb": resident.get("rss_mb") or child_rss_mb(),
        },
        "samples": samples, "job": job, "last": last, "history": history, "logs": logs[-60:],
        "ready": readiness(),
        "resident": {"status": resident["status"], "pid": resident["pid"],
                     "load_seconds": resident["load_seconds"], "warmup_seconds": resident.get("warmup_seconds"), "rss_mb": resident["rss_mb"],
                     "warmup_mode": resident.get("warmup_mode"), "requests": resident["requests"], "threads": THREADS},
        "agent": index,
    }


def prepare_image(path, max_edge=None):
    """Downscale the input so the ViT pass stays cheap; returns the path actually used."""
    if not max_edge or max_edge <= 0:
        return path
    try:
        import pillow_heif
        from PIL import Image, ImageOps

        pillow_heif.register_heif_opener()
        source = Path(path)
        with Image.open(source) as image:
            image = ImageOps.exif_transpose(image)
            if max(image.size) <= max_edge:
                return path
            image.thumbnail((max_edge, max_edge), Image.LANCZOS)
            out = RUNS_DIR / "prepared" / f"{source.stem}-{max_edge}.png"
            out.parent.mkdir(parents=True, exist_ok=True)
            image.convert("RGB").save(out)
        return str(out)
    except Exception as exc:  # noqa: BLE001
        log(f"图片预处理失败，改用原图：{exc}", "error")
        return path


def describe(obj):
    generation = obj.get("generation") or {}
    embedding = obj.get("embedding") or {}
    text = (generation.get("text") or "").strip()
    tokens = generation.get("token_ids") or []
    seconds = generation.get("seconds") or 0
    result = {
        "seconds": seconds or embedding.get("seconds"),
        "text": text, "chars": len(text),
        "chars_per_s": round(len(text) / seconds, 2) if text and seconds else None,
        "tokens": len(tokens) or None,
        "tok_per_s": round(len(tokens) / seconds, 2) if tokens and seconds else None,
        "input_tokens": (generation.get("input") or embedding.get("input") or {}).get("input_tokens"),
        "visual_native": (generation.get("input") or embedding.get("input") or {}).get("native_visual_tokens"),
        "visual_compact": (generation.get("input") or embedding.get("input") or {}).get("compact_visual_tokens"),
    }
    if embedding:
        vectors = embedding.get("embeddings") or {}
        dim = next(iter(vectors), None)
        vector = vectors.get(dim) or []
        result["embed_dim"] = int(dim) if dim else None
        result["embed_norm"] = round(sum(v * v for v in vector) ** 0.5, 4) if vector else None
    return result


def run_job(job):
    with LOCK:
        STATE["job"] = {"status": "running", "kind": job.get("kind"), "task": job["task"], "id": job["id"],
                        "started": time.time(), "elapsed": 0, "error": None}
    RUNS_DIR.mkdir(parents=True, exist_ok=True)
    log(f"开始 {job['task']}：{job.get('label') or job['task']}")
    started = time.time()
    try:
        payload = {}
        if job.get("image"):
            payload["image"] = prepare_image(job["image"], job.get("max_edge"))
        if job.get("prompt"):
            payload["prompt"] = job["prompt"]
        if job["task"] == "generate":
            payload["max_new_tokens"] = MAX_NEW_TOKENS
            result = {"generation": resident_call("generate", payload, timeout=TIMEOUT)}
        else:
            payload["dims"] = [AGENT_DIM]
            result = {"embedding": resident_call("embed", payload, timeout=TIMEOUT)}
        out = RUNS_DIR / f"{datetime.now().strftime('%Y%m%dT%H%M%S')}-{job['task']}.json"
        out.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        elapsed = round(time.time() - started, 1)
        record = {"at": time.time(), "time": datetime.now().strftime("%H:%M:%S"), "task": job["task"],
                  "label": job.get("label"), "image": job.get("image"), "prompt": job.get("prompt"),
                  "wall": elapsed, "output": str(out), **describe(result)}
        with LOCK:
            STATE["job"] = {"status": "done", "kind": job.get("kind"), "task": job["task"], "id": job["id"],
                            "started": started, "elapsed": elapsed, "error": None}
            STATE["last"] = record
            STATE["history"].append(record)
            del STATE["history"][:-40]
        log(f"完成 {job['task']}：{elapsed}s")
    except Exception as exc:  # noqa: BLE001
        elapsed = round(time.time() - started, 1)
        message = str(exc).strip() or exc.__class__.__name__
        with LOCK:
            STATE["job"] = {"status": "error", "kind": job.get("kind"), "task": job["task"], "id": job["id"],
                            "started": started, "elapsed": elapsed, "error": message}
        log(f"失败 {job['task']}：{message[:300]}", "error")


def worker():
    while True:
        job = JOBS.get()
        try:
            with MODEL_GATE.background():
                run_job(job)
        except Exception as exc:  # noqa: BLE001
            log(f"调度异常：{exc}", "error")
        finally:
            JOBS.task_done()


def agent_documents():
    ledger = json.loads((AGENT_DIR / "ledger.json").read_text(encoding="utf-8"))
    memories = json.loads((AGENT_DIR / "memories.json").read_text(encoding="utf-8"))
    docs = []
    for record in ledger["records"]:
        text = (f"{record['date']} {record['category']}支出 {record['amount']} 元，"
                f"收款方 {record['counterparty']}。备注：{record['note']}")
        docs.append({"id": record["id"], "kind": "ledger",
                     "title": f"{record['date']} · {record['category']} · ¥{record['amount']:,}",
                     "text": text, "meta": record, "content": [{"type": "text", "text": text}]})
    for memory in memories["memories"]:
        body = {"id": memory["id"], "kind": memory["kind"], "title": memory["title"],
                "text": memory["text"], "meta": memory}
        if memory.get("image"):
            path = AGENT_DIR / memory["image"]
            body["image"] = str(path)
            body["content"] = [{"type": "image", "path": str(path)},
                               {"type": "text", "text": f"{memory['title']}。{memory['text']}"}]
        else:
            body["content"] = [{"type": "text", "text": f"{memory['title']}。{memory['text']}"}]
        docs.append(body)
    return docs


def publish_index(items, built):
    matrix = np.asarray([item["vector"] for item in items], dtype=np.float64)
    for row, item in enumerate(items):
        del item["vector"]
        item["_row"] = row
    with INDEX_LOCK:
        INDEX.update(items=items, matrix=matrix, built=built, building=False, error=None)


CATEGORY_HINTS = {
    "房租": ["房租", "租房", "租金", "押金"],
    "订阅": ["订阅", "会员"],
    "餐饮": ["餐饮", "吃饭", "外卖", "聚餐"],
    "交通": ["交通", "车票", "高铁", "打车"],
    "旅行": ["旅行", "住宿", "酒店"],
    "数码": ["数码", "键盘", "耳机", "手机"],
    "医疗": ["医疗", "体检", "看病"],
    "服饰": ["服饰", "衣服", "外套"],
}
TOTAL_HINTS = ["多少", "一共", "合计", "总共", "花了", "总花"]


def detect_category(question):
    for category, words in CATEGORY_HINTS.items():
        if any(word in question for word in words):
            return category
    return None


def filter_by_category(evidence, category):
    if not category:
        return evidence
    kept = [item for item in evidence if item["kind"] != "ledger"
            or (item["meta"] or {}).get("category") == category]
    return kept


def build_agent_index(force=False):
    with INDEX_LOCK:
        if INDEX["building"]:
            return False
        if not force and INDEX["items"]:
            return True
        INDEX["building"] = True
    started = time.time()
    log("构建本地记忆索引（文本 + 图片嵌入）")
    try:
        docs = agent_documents()
        if not force and INDEX_FILE.is_file():
            cached = json.loads(INDEX_FILE.read_text(encoding="utf-8"))
            if cached.get("count") == len(docs) and cached.get("dim") == AGENT_DIM:
                publish_index(cached["items"], cached.get("built"))
                log(f"复用索引 {len(docs)} 条")
                return True
        resident_start()
        if not READY_EVENT.wait(240):
            raise RuntimeError("模型加载失败")
        items = []
        for doc in docs:
            with MODEL_GATE.background():
                result = resident_call("embed", {"content": doc["content"], "dims": [AGENT_DIM]}, timeout=300)
            items.append({**{k: v for k, v in doc.items() if k != "content"},
                          "vector": result["embeddings"][str(AGENT_DIM)],
                          "embed_seconds": round(result.get("seconds") or 0, 2)})
        built = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        INDEX_FILE.parent.mkdir(parents=True, exist_ok=True)
        INDEX_FILE.write_text(json.dumps({"count": len(items), "dim": AGENT_DIM, "built": built,
                                          "model": "WePocketModel1.0-4B-GGUF-q4", "items": items},
                                         ensure_ascii=False), encoding="utf-8")
        publish_index(items, built)
        log(f"索引完成 {len(items)} 条，用时 {round(time.time()-started,1)}s")
        return True
    except Exception as exc:  # noqa: BLE001
        with INDEX_LOCK:
            INDEX.update(building=False, error=str(exc))
        log(f"索引失败：{exc}", "error")
        return False


def index_status():
    with INDEX_LOCK:
        return {"count": len(INDEX["items"]), "built": INDEX["built"],
                "building": INDEX["building"], "error": INDEX["error"]}


def retrieve(question, items, matrix, first_deadline, top_k=AGENT_TOP_K):
    embed_started = time.monotonic()
    query = resident_call("embed", {"prompt": question, "dims": [AGENT_DIM]}, first_deadline=first_deadline)
    ranked_at = time.monotonic()
    query["embed_wall_seconds"] = ranked_at - embed_started
    scored = rank_candidates(items, matrix, query["embeddings"][str(AGENT_DIM)], top_k)
    query["ranking_seconds"] = time.monotonic() - ranked_at
    return scored, query


def agent_ask(question, context=None, on_delta=None):
    started = time.monotonic()
    MODEL_GATE.note_interaction()
    first_deadline = started + 60
    with INDEX_LOCK:
        items = INDEX["items"]
        matrix = INDEX.get("matrix")
    if not items:
        raise RuntimeError("本地索引尚未就绪")
    candidates = select_candidates(question, items, context=context)
    direct = exact_lookup(question, candidates)
    scoped_at = time.monotonic()
    if direct is not None:
        answer, evidence = direct
        if on_delta:
            on_delta(answer)
        return {"ok": True, "question": question, "answer": answer, "evidence": evidence,
                "steps": [{"name": "lookup", "label": "按来源查证", "seconds": round(scoped_at-started, 3),
                           "detail": "读取本地记录"}], "route": "lookup",
                "total_seconds": round(time.monotonic() - started, 3)}
    with MODEL_GATE.foreground(timeout=max(0, first_deadline - scoped_at)):
        admitted_at = time.monotonic()
        steps = []
        evidence, query = retrieve(question, candidates, matrix, first_deadline)
        category = detect_category(question)
        evidence = filter_by_category(evidence, category)
        ledger_items = [item for item in evidence if item["kind"] == "ledger"]
        check = None
        if ledger_items and any(word in question for word in TOTAL_HINTS):
            check = {"amount": sum((item["meta"] or {}).get("amount") or 0 for item in ledger_items),
                     "count": len(ledger_items), "category": category}
        steps.append({"name": "embed", "label": "检索问题向量",
                      "seconds": round(query.get("seconds") or 0, 2),
                      "detail": f"{query.get('input', {}).get('input_tokens')} tokens · {AGENT_DIM}d"})
        steps.append({"name": "retrieve", "label": "本地记忆检索",
                      "seconds": round(scoped_at - started + query["ranking_seconds"], 3),
                      "detail": f"扫描 {len(candidates)} 条 · top-{len(evidence)} · 最高 {evidence[0]['score'] if evidence else 0}"})
        pack_started = time.monotonic()
        prompt, evidence, _ = assemble_evidence(question, evidence, count_tokens=lambda s: count_tokens(s, first_deadline),
                                                           max_input_tokens=1024, check=check)
        if check and {i["id"] for i in ledger_items} != {i["id"] for i in evidence if i["kind"] == "ledger"}:
            check = None
            prompt, evidence, _ = assemble_evidence(question, evidence, count_tokens=lambda s: count_tokens(s, first_deadline),
                                                    max_input_tokens=1024)
        dispatched = time.monotonic()
        first_text = None
        def forward(text):
            nonlocal first_text
            if first_text is None and text.strip():
                first_text = time.monotonic()
            if on_delta:
                on_delta(text)

        generation = resident_call("generate", {"prompt": prompt, "max_input_tokens": 1024,
                                                "max_new_tokens": AGENT_MAX_TOKENS, "stream": True},
                                   on_delta=forward, first_deadline=first_deadline)
        if generation.get("finish_reason") == "repetition":
            raise RuntimeError("模型输出重复，已停止本次回答")
        tokens = len(generation.get("token_ids") or [])
        seconds = generation.get("seconds") or 0
        steps.append({"name": "generate", "label": "生成带依据的回答",
                      "seconds": round(seconds, 2), "tokens": tokens,
                      "tok_per_s": round(tokens / seconds, 2) if seconds else None,
                      "detail": f"输入 {generation.get('input', {}).get('input_tokens')} · 输出 {tokens} tokens"})
        state = "用户问题：" + question + "\n检索到的记录：" + "；".join(
            f"[{i+1}] {item['title']}" for i, item in enumerate(evidence))
        request = {"state": state, "questions": {"q": {"type": "choice",
                   "instructions": "判断检索到的本地记录是否足以直接回答用户问题。",
                   "criteria": {"answer": "证据充分，可以直接回答",
                                "clarify": "证据不足，需要向用户追问",
                                "decline": "记录中没有相关信息，应说明无法回答"}}}}
        decision = resident_call("decision", {"request": request}, timeout=TIMEOUT)
        probabilities = ((decision.get("answers") or {}).get("q") or {}).get("probabilities") \
            or decision.get("probabilities") or {}
        label = max(probabilities, key=probabilities.get) if isinstance(probabilities, dict) and probabilities else None
        steps.append({"name": "decision", "label": "路由下一步动作",
                      "seconds": round(decision.get("seconds") or 0, 2),
                      "tokens": decision.get("input", {}).get("input_tokens"),
                      "detail": f"candidates {decision.get('candidate_count')} · {label}"})
        answer_text = (generation.get("text") or "").strip()
        if check:
            check["consistent"] = str(check["amount"]) in answer_text.replace(",", "").replace("，", "")
        return {"ok": True, "question": question,
                "answer": answer_text,
                "timings": {"scope_s": scoped_at-started, "queue_s": admitted_at-scoped_at,
                            "embed_wall_s": query["embed_wall_seconds"], "rank_s": query["ranking_seconds"],
                            "pack_s": dispatched-pack_started,
                            "dispatch_to_text_s": first_text-dispatched if first_text else None,
                            "service_to_text_s": first_text-started if first_text else None},
                "check": check, "category": category,
                "evidence": evidence, "steps": steps,
                "total_seconds": round(time.monotonic() - started, 2), "route": "model",
                "model_ttft": generation.get("ttft_seconds"), "finish_reason": generation.get("finish_reason"),
                "gen_tokens": tokens, "gen_tok_per_s": round(tokens / seconds, 2) if seconds else None,
                "prompt_tokens": generation.get("input", {}).get("input_tokens"),
                "decision": {"label": label, "probabilities": probabilities},
                "resident": {"rss_mb": RESIDENT.get("rss_mb"), "load_seconds": RESIDENT.get("load_seconds"),
                             "threads": THREADS},
                "at": time.time(), "time": datetime.now().strftime("%H:%M:%S")}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        return

    def _send(self, body, content_type, code=200):
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _json(self, obj, code=200):
        self._send(json.dumps(obj, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8", code)

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/api/agent/profile":
            job_id = (urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query).get("id") or [""])[0]
            try:
                self._json(PROFILE_JOBS.get(job_id))
            except KeyError:
                self._json({"error": "找不到画像任务"}, 404)
            return
        if path in ("/", "/index.html"):
            self._send(INDEX_PAGE.read_bytes(), "text/html; charset=utf-8")
            return
        if path in ("/agent", "/agent.html"):
            self._send(AGENT_PAGE.read_bytes(), "text/html; charset=utf-8")
            return
        if path == "/api/state":
            self._json(snapshot())
            return
        if path == "/api/agent/state":
            self._json({"index": index_status(), "resident": RESIDENT["status"], "threads": THREADS})
            return
        if path == "/api/agent/asset":
            raw = (urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query).get("path") or [""])[0]
            target = (AGENT_DIR / raw).resolve()
            if not target.is_relative_to((AGENT_DIR / "photos").resolve()) or not target.is_file():
                self._json({"error": "not found"}, 404)
                return
            ctype = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
                     ".webp": "image/webp"}.get(target.suffix.lower(), "application/octet-stream")
            self._send(target.read_bytes(), ctype)
            return
        if path == "/api/stream":
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "keep-alive")
            self.end_headers()
            try:
                while True:
                    self.wfile.write(b"data: " + json.dumps(snapshot(), ensure_ascii=False).encode("utf-8") + b"\n\n")
                    self.wfile.flush()
                    time.sleep(SAMPLE_SECONDS)
            except (BrokenPipeError, ConnectionResetError, OSError):
                return
        self._json({"error": "not found"}, 404)

    def do_POST(self):
        path = self.path.split("?")[0]
        origin = self.headers.get("Origin")
        if origin and urllib.parse.urlsplit(origin).netloc != self.headers.get("Host"):
            self._json({"error": "只接受本机助手页面的请求"}, 403)
            return
        try:
            length = int(self.headers.get("Content-Length") or 0)
            if length < 0 or length > 2 * 1024 * 1024:
                self.close_connection = True
                self._json({"error": "请求超过输入上限"}, 413)
                return
            body = json.loads(self.rfile.read(length) or b"{}")
            if not isinstance(body, dict):
                raise ValueError("object required")
        except (ValueError, UnicodeError):
            self._json({"error": "bad request"}, 400)
            return
        if path in ("/api/agent/profile", "/api/agent/profile/cancel"):
            try:
                if path.endswith("/cancel"):
                    self._json(PROFILE_JOBS.cancel(body["id"]))
                else:
                    self._json(PROFILE_JOBS.submit(body.get("records"), scope=body.get("scope"),
                                                   reviewed_job_id=body.get("reviewed_job_id")), 202)
            except (TypeError, ValueError) as exc:
                self._json({"error": str(exc)}, 400)
            except KeyError:
                self._json({"error": "找不到画像任务"}, 404)
            except RuntimeError as exc:
                self._json({"error": str(exc)}, 429)
            return
        if path == "/api/agent/ask":
            question = body.get("question")
            question = question.strip() if isinstance(question, str) else ""
            context = body.get("context")
            if context is not None and (not isinstance(context, dict) or
                    any(k not in {"activity_id", "scope", "revision", "source_id"}
                        or not isinstance(v, str) or not v.strip() for k, v in context.items())):
                self._json({"error": "无效的证据范围"}, 400)
                return
            if not question:
                self._json({"error": "question required"}, 400)
                return
            if len(question) > 500:
                self._json({"error": "question too long"}, 400)
                return
            if "application/x-ndjson" in self.headers.get("Accept", ""):
                self.send_response(200)
                self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Connection", "close")
                self.end_headers()
                self.close_connection = True

                def event(kind, **fields):
                    self.wfile.write((json.dumps({"type": kind, **fields}, ensure_ascii=False) + "\n").encode())
                    self.wfile.flush()

                try:
                    result = agent_ask(question, context, lambda delta: event("delta", text=delta))
                    event("done", result=result)
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                    pass
                except Exception as exc:
                    event("error", error=str(exc))
                return
            try:
                self._json(agent_ask(question, context))
            except Exception as exc:  # noqa: BLE001
                log(f"Agent 失败：{exc}", "error")
                self._json({"error": str(exc)}, 500)
            return
        if path == "/api/agent/reindex":
            if INDEX["building"]:
                self._json({"error": "索引正在构建"}, 409)
                return
            threading.Thread(target=build_agent_index, kwargs={"force": True}, daemon=True).start()
            self._json({"ok": True, "building": True})
            return
        if path != "/api/run":
            self._json({"error": "not found"}, 404)
            return
        task = body.get("task") or "generate"
        if task not in {"generate", "embed"}:
            self._json({"error": "task must be generate or embed"}, 400)
            return
        image = (body.get("image") or "").strip()
        if image and not Path(image).is_file():
            self._json({"error": f"image not found: {image}"}, 400)
            return
        prompt = (body.get("prompt") or "").strip()
        if not image and not prompt:
            self._json({"error": "prompt or image required"}, 400)
            return
        ready = readiness()
        if not (ready["model_language"] and ready["model_vision"] and ready["runtime"]):
            self._json({"error": "模型或运行时尚未就绪", "ready": ready}, 409)
            return
        with LOCK:
            STATE["job_id"] += 1
            job_id = STATE["job_id"]
            busy = STATE["job"]["status"] in {"running", "queued"}
        if busy:
            self._json({"error": "已有任务在运行"}, 409)
            return
        job = {"id": job_id, "task": task, "kind": "image" if image else "text",
               "image": image or None, "prompt": prompt or None,
               "max_edge": int(body.get("max_edge") or 0),
               "label": "单图理解" if image else ("多模态嵌入" if task == "embed" else "文本生成")}
        JOBS.put(job)
        with LOCK:
            STATE["job"] = {"status": "queued", "kind": job["kind"], "task": task, "id": job_id,
                            "started": None, "elapsed": 0, "error": None}
        log(f"任务入队：{job['label']}")
        self._json({"ok": True, "job": job})


def main():
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    server.daemon_threads = True
    RUNS_DIR.mkdir(parents=True, exist_ok=True)
    threading.Thread(target=sampler, daemon=True).start()
    threading.Thread(target=worker, daemon=True).start()
    log(f"看板服务启动 http://{HOST}:{PORT}")
    ready = readiness()
    log("就绪状态 模型语言=%s 视觉=%s 运行时=%s" % (ready["model_language"], ready["model_vision"], ready["runtime"]))
    resident_start()
    threading.Thread(target=build_agent_index, daemon=True).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        with STREAM_LOCK:
            if CURRENT["stdin"]:
                CURRENT["stdin"].close()



if __name__ == "__main__":
    main()
