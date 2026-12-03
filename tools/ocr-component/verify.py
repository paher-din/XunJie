"""Verify a locally built Windows candidate from its ZIP in a fresh directory."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import struct
import subprocess
import tempfile
import time
import zipfile
import zlib


def blank_png(path, *, oversize=False):
    def chunk(tag, payload):
        return struct.pack(">I", len(payload)) + tag + payload + struct.pack(">I", zlib.crc32(tag + payload))
    width, height = (2049, 2048) if oversize else (96, 96)
    header = struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0)
    rows = (b"\0" + b"\xff" * 96) * 96
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))


def examined_process(process, root):
    # Query while the worker waits for the next page; this includes startup and the first inference.
    script = (
        "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);"
        f"$p=Get-Process -Id {process.pid} -ErrorAction Stop;"
        "$dlls=@($p.Modules | Where-Object ModuleName -Match "
        r"'^(python[0-9]*|msvcp140(_[0-9]+)?|vcruntime140(_[0-9]+)?)\.dll$' | "
        "Select-Object -ExpandProperty FileName);"
        "[PSCustomObject]@{peak=$p.PeakWorkingSet64;dlls=$dlls}|ConvertTo-Json -Compress"
    )
    shell = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    raw = subprocess.check_output([str(shell), "-NoProfile", "-NonInteractive", "-Command", script], timeout=20)
    report = json.loads(raw.decode("utf-8-sig"))
    loaded = [Path(name) for name in report["dlls"]]
    required = {"python313.dll", "msvcp140.dll", "msvcp140_1.dll"}
    if not required.issubset({p.name.lower() for p in loaded}) or not all(p.is_relative_to(root) for p in loaded):
        raise AssertionError(f"Worker used an unexpected Python or Visual C++ runtime: {loaded}")
    return report["peak"]


def unpack(manifest_path, root):
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    name = manifest["archive"]
    if Path(name).name != name:
        raise ValueError("Expected a sibling component archive")
    archive = manifest_path.with_name(name)
    with archive.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != manifest["sha256"]:
            raise ValueError("Archive SHA-256 mismatch")
    if archive.stat().st_size != manifest["archiveBytes"]:
        raise ValueError("Archive size mismatch")
    with zipfile.ZipFile(archive) as package:
        used = 0
        for entry in package.infolist():
            member = PurePosixPath(entry.filename)
            if member.is_absolute() or ".." in member.parts or ":" in entry.filename or "\\" in entry.filename:
                raise ValueError("Unexpected member path")
            used += entry.file_size
        if used != manifest["installedBytes"]:
            raise ValueError("Unpacked size mismatch")
        package.extractall(root)
    info = json.loads((root / "component.json").read_text(encoding="utf-8"))
    if any(info[k] != manifest[k] for k in ("version", "platform", "protocolVersion")):
        raise ValueError("Inconsistent component identity")
    if info["executable"] != "runtime/python.exe" or info["arguments"] != ["-I", "-B", "worker.py"]:
        raise ValueError("Unexpected component entry point")
    return manifest


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def exercise(root, private):
    system = Path(os.environ["SystemRoot"])
    env = {"SystemRoot": str(system), "WINDIR": str(system), "PATH": str(system / "System32"),
           "TEMP": str(private), "TMP": str(private), "USERPROFILE": str(private),
           "APPDATA": str(private), "LOCALAPPDATA": str(private)}
    sample = str(root / "self-test.png")
    empty = private / "blank.png"
    blank_png(empty)
    oversized = private / "oversize.png"
    blank_png(oversized, oversize=True)
    start = time.perf_counter()
    info = json.loads((root / "component.json").read_text(encoding="utf-8"))
    command = [str(root / info["executable"]), *info["arguments"]]
    with subprocess.Popen(command, cwd=root, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          text=True, encoding="utf-8") as process, ThreadPoolExecutor(max_workers=1) as reader:
        def exchange(payload):
            process.stdin.write(payload + "\n")
            process.stdin.flush()
            try:
                line = reader.submit(process.stdout.readline).result(timeout=90)
            except TimeoutError:
                process.kill()
                raise
            reply = json.loads(line)
            if reply["protocolVersion"] != 1:
                raise ValueError("Unexpected reply version")
            return reply

        def page(key, path):
            reply = exchange(json.dumps({"protocolVersion": 1, "id": key, "image": str(path)}))
            if reply["id"] != key:
                raise ValueError("Incorrect page id")
            return reply

        try:
            result = page("first", sample)
            cold = time.perf_counter() - start
            text = " ".join(line["text"] for line in result["lines"])
            require(result["ok"] and all(k in text for k in ("进位标志", "ALU", "4072")), "Wrong sample text")
            require(all(0 <= line["confidence"] <= 1 and len(line["box"]) == 4 for line in result["lines"]),
                    "Invalid recognition geometry or confidence")
            require(exchange("{")["error"] == "invalid-request", "Malformed request was accepted")
            require(page("missing", private / "absent.png")["error"] == "unreadable-image", "Missing page not reported")
            require(page("oversize", oversized)["error"] == "image-limit", "Oversized page was accepted")
            require(page("blank", empty)["lines"] == [], "Blank page produced text")
            warm_start = time.perf_counter()
            require(page("second", sample)["lines"] == result["lines"], "Repeated page produced a different result")
            warm = time.perf_counter() - warm_start
            peak = examined_process(process, root)
            process.stdin.close()
            if process.wait(timeout=10) != 0:
                raise AssertionError("Unclean worker shutdown")
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()
    return {"recognized": text, "firstPageMs": round(cold * 1000), "repeatPageMs": round(warm * 1000),
            "peakWorkingSetBytes": peak}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="xj ocr verify ") as tmp:
        root = Path(tmp) / "component"
        # Exercise native DLL imports beyond MAX_PATH even on machines with a short TEMP.
        while len(str(root)) < 180:
            root = root / "long student profile directory"
        private = Path(tmp) / "empty profile"
        private.mkdir()
        manifest = unpack(args.manifest.resolve(), root)
        metrics = exercise(root, private)
    print(json.dumps({**manifest, **metrics}, ensure_ascii=False))


if __name__ == "__main__":
    main()
