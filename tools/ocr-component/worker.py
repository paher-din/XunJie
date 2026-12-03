"""Offline CPU OCR worker. Read one UTF-8 JSON request per PNG, in input order."""
import argparse
from contextlib import redirect_stdout
import hashlib
import json
import os
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent
PROTOCOL = 1
MAX_PIXELS = 2048 * 2048
MAX_BYTES = 16 * 1024 * 1024
MAX_REQUEST = 64 * 1024
SAMPLE_WORDS = ("进位标志", "ALU", "4072")


def deny_network(event, _args):
    if event in ("socket.connect", "socket.getaddrinfo", "socket.sendto"):
        raise PermissionError("The OCR worker runs offline")


class PageError(Exception):
    """A bad request or a single unreadable page; subsequent pages may still run."""


def native_path(value):
    path = Path(value)
    if sys.platform == "win32" and path.is_absolute() and len(path.drive) == 2:
        return "\\\\?\\" + os.path.normpath(path)
    return str(value)


def load_engine():
    # Windows' native extension loader also needs extended paths under long user profiles.
    sys.path[:] = [native_path(entry) for entry in sys.path]
    from rapidocr import RapidOCR

    lock = json.loads((ROOT / "sources.json").read_text(encoding="utf-8"))
    model_dir = ROOT / "runtime" / "Lib" / "site-packages" / "rapidocr" / "models"
    params = {
        "Global.log_level": "error",
        "EngineConfig.onnxruntime.intra_op_num_threads": 2,
        "EngineConfig.onnxruntime.inter_op_num_threads": 1,
    }
    for role, key in (("Det", "det"), ("Cls", "cls"), ("Rec", "rec")):
        path = Path(native_path(model_dir / lock["models"][key]["filename"]))
        if not path.is_file():
            raise FileNotFoundError(f"Missing packaged {key} model")
        params[role + ".model_path"] = str(path)
    return RapidOCR(params=params)


def local_image(value):
    if not isinstance(value, str) or not value or "\x00" in value:
        raise PageError("invalid-image")
    path = Path(value)
    # The host passes temporary local raster pages. Do not open URLs, network shares or device paths.
    if not path.is_absolute() or not path.drive.endswith(":") or len(path.drive) != 2:
        raise PageError("invalid-image")
    path = Path(native_path(path))
    from PIL import Image

    try:
        size = path.stat().st_size
        if size > MAX_BYTES:
            raise PageError("image-limit")
        with Image.open(path, formats=("PNG",)) as image:
            if image.width * image.height > MAX_PIXELS:
                raise PageError("image-limit")
            return image.convert("RGB")
    except Image.DecompressionBombError as error:
        raise PageError("image-limit") from error
    except (OSError, ValueError, OverflowError) as error:
        raise PageError("unreadable-image") from error


def recognize(engine, path):
    with local_image(path) as image:
        result = engine(image)
    if not result.txts:
        return []
    return [
        {"text": text, "confidence": float(score), "box": box.tolist()}
        for text, score, box in zip(result.txts, result.scores, result.boxes, strict=True)
    ]


def respond(payload):
    print(json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(",", ":")), flush=True)


def serve():
    engine = None
    stream = sys.stdin.buffer
    while raw := stream.readline(MAX_REQUEST + 1):
        request_id = None
        try:
            if len(raw) > MAX_REQUEST:
                while raw and not raw.endswith(b"\n"):
                    raw = stream.readline(MAX_REQUEST + 1)
                raise PageError("request-limit")
            try:
                payload = json.loads(raw.decode("utf-8"))
            except (ValueError, RecursionError) as error:
                raise PageError("invalid-request") from error
            if not isinstance(payload, dict) or not isinstance(payload.get("id"), str):
                raise PageError("invalid-request")
            request_id = payload["id"]
            version = payload.get("protocolVersion")
            if not request_id or len(request_id) > 128 or type(version) is not int or version != PROTOCOL:
                raise PageError("invalid-request")
            with redirect_stdout(sys.stderr):
                if engine is None:
                    engine = load_engine()
                lines = recognize(engine, payload.get("image"))
            response = {"id": request_id, "ok": True, "lines": lines}
        except PageError as error:
            response = {"id": request_id, "ok": False, "error": str(error)}
        except Exception as error:
            # Do not expose page content, model internals or a student's file path on stdout.
            print(f"OCR error: {type(error).__name__}", file=sys.stderr, flush=True)
            respond({"protocolVersion": PROTOCOL, "id": request_id, "ok": False, "error": "engine-error"})
            return 1
        respond({"protocolVersion": PROTOCOL, **response})
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    sys.stdout.reconfigure(encoding="utf-8", errors="backslashreplace")
    sys.addaudithook(deny_network)
    if args.self_test:
        with redirect_stdout(sys.stderr):
            engine = load_engine()
            lines = recognize(engine, str(ROOT / "self-test.png"))
            characters = engine.text_rec.session.get_character_list()
        words = " ".join(line["text"] for line in lines)
        ok = all(word in words for word in SAMPLE_WORDS)
        digest = hashlib.sha256("\n".join(characters).encode("utf-8")).hexdigest()
        lock = json.loads((ROOT / "sources.json").read_text(encoding="utf-8"))
        sessions = (engine.text_det, engine.text_cls, engine.text_rec)
        providers = sorted({p for stage in sessions for p in stage.session.session.get_providers()})
        ok = ok and digest == lock["dictionary"]["sha256"] and providers == ["CPUExecutionProvider"]
        respond({"protocolVersion": PROTOCOL, "ok": ok, "text": words, "providers": providers,
                 "dictionaryEntries": len(characters), "dictionarySha256": digest})
        return 0 if ok else 1
    return serve()


if __name__ == "__main__":
    raise SystemExit(main())
