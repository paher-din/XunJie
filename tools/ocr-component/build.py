"""Build the separate Windows x64 CPU component using hash-pinned release artifacts."""
import argparse
import csv
import hashlib
from importlib import metadata
import json
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request
import zipfile

SOURCE = Path(__file__).resolve().parent
LOCK = json.loads((SOURCE / "win-x64.lock.json").read_text(encoding="utf-8"))


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def filename(artifact):
    return Path(urllib.parse.urlsplit(artifact["url"]).path).name


def acquire(artifact, cache, offline):
    dest = cache / filename(artifact)
    expected = artifact["sha256"]
    if dest.is_file() and sha256(dest) == expected:
        return dest
    if offline:
        raise ValueError(f"Missing or invalid cached input: {dest.name}")
    for attempt in range(3):
        with tempfile.NamedTemporaryFile(dir=cache, suffix=".part", delete=False) as output:
            partial = Path(output.name)
        try:
            with urllib.request.urlopen(artifact["url"], timeout=45) as response, partial.open("wb") as output:
                shutil.copyfileobj(response, output, length=1024 * 1024)
            if sha256(partial) != expected:
                raise ValueError(f"Checksum mismatch for {dest.name}")
            os.replace(partial, dest)
            print(f"Verified {dest.name}", flush=True)
            return dest
        except (OSError, ValueError):
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)
        finally:
            partial.unlink(missing_ok=True)


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


def write_notices(stage, site):
    lines = [
        "Third-party components included in this distribution",
        "CPython runtime and bundled libraries: runtime/LICENSE.txt.",
        "Microsoft Visual C++ redistributable libraries (see sources.json for versions and digests).",
        "Microsoft Visual Studio license terms and REDIST list: "
        "https://learn.microsoft.com/cpp/windows/redistributing-visual-cpp-files",
        "PaddleOCR weights and the recognition dictionary embedded in the recognition model: "
        "see the RapidOCR distribution's MODEL_LICENSES.md and accompanying licenses.",
        "Exact input artifacts and their SHA-256 digests are listed in sources.json.",
        "",
    ]
    for dist in sorted(metadata.distributions(path=[str(site)]), key=lambda d: d.metadata["Name"].lower()):
        lines.append(f"{dist.metadata['Name']} {dist.version}")
        for entry in sorted(dist.files or [], key=str):
            name = entry.name.lower()
            if any(key in name for key in ("license", "copying", "notice", "copyright")) or name == "metadata":
                file = Path(dist.locate_file(entry))
                if file.is_file() and file.is_relative_to(stage):
                    lines.append("  " + file.relative_to(stage).as_posix())
        lines.append("")
    (stage / "THIRD-PARTY-NOTICES.txt").write_text("\n".join(lines), encoding="utf-8")


def populate(stage, cache, vc_redist):
    runtime = stage / "runtime"
    with zipfile.ZipFile(cache / filename(LOCK["python"])) as archive:
        archive.extractall(runtime)
    for library in LOCK["vcRedist"]["files"]:
        source = vc_redist / library["filename"]
        if sha256(source) != library["sha256"]:
            raise ValueError(f"Unexpected Visual C++ redistributable: {source.name}")
        shutil.copyfile(source, runtime / source.name)
    site = runtime / "Lib" / "site-packages"
    requirements = stage.parent / "requirements.txt"
    requirements.write_text("".join(f"{w['name']}=={w['version']} --hash=sha256:{w['sha256']}\n"
                                    for w in LOCK["wheels"]), encoding="utf-8")
    subprocess.run([sys.executable, "-m", "pip", "--isolated", "--disable-pip-version-check", "install",
                    "--quiet", "--no-input", "--no-index", "--no-deps", "--no-compile", "--require-hashes",
                    "--only-binary=:all:", "--find-links", str(cache), "--target", str(site),
                    "-r", str(requirements)], check=True)
    # Only the worker is invoked. Generated shell entry points refer to the build interpreter.
    script_dir = site / "bin"
    if script_dir.is_dir():
        shutil.rmtree(script_dir)
        # pip records hashes of launcher EXEs it generated on this build host.
        for record in site.glob("*.dist-info/RECORD"):
            with record.open(encoding="utf-8", newline="") as stream:
                rows = list(csv.reader(stream))
            retained = [row for row in rows if not row[0].startswith("../../bin/")]
            if len(retained) != len(rows):
                with record.open("w", encoding="utf-8", newline="") as stream:
                    csv.writer(stream).writerows(retained)
    path_file, = runtime.glob("python*._pth")
    path_file.write_text("python313.zip\n.\nLib/site-packages\nimport site\n", encoding="ascii")
    for resource in LOCK["models"].values():
        path = site / "rapidocr" / "models" / resource["filename"]
        if sha256(path) != resource["sha256"]:
            raise ValueError(f"Unexpected bundled model: {path.name}")
    write_notices(stage, site)
    for name in ("worker.py", "self-test.png"):
        shutil.copyfile(SOURCE / name, stage / name)
    shutil.copyfile(SOURCE / "win-x64.lock.json", stage / "sources.json")
    metadata = {"version": LOCK["version"], "protocolVersion": LOCK["protocolVersion"],
                "platform": LOCK["platform"], "executable": "runtime/python.exe",
                "arguments": ["-I", "-B", "worker.py"]}
    write_json(stage / "component.json", metadata)
    subprocess.run([str(runtime / "python.exe"), "-I", "-B", str(stage / "worker.py"), "--self-test"],
                   cwd=stage, check=True, timeout=120)


def build(cache, out, vc_redist):
    if out.exists():
        raise FileExistsError("Choose a new output directory for this candidate")
    out.parent.mkdir(parents=True, exist_ok=True)
    basename = f"xunjie-ocr-{LOCK['platform']}-{LOCK['version']}"
    with tempfile.TemporaryDirectory(prefix=".ocr-", dir=out.parent) as temporary:
        workspace = Path(temporary)
        stage = workspace / "component"
        stage.mkdir()
        populate(stage, cache, vc_redist)
        release = workspace / "release"
        release.mkdir()
        package = release / (basename + ".zip")
        installed_bytes = 0
        allocation_bytes = 0
        with zipfile.ZipFile(package, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
            for path in sorted(stage.rglob("*")):
                if path.is_file():
                    # Normalize member timestamps so fresh offline rebuilds can be compared.
                    info = zipfile.ZipInfo(path.relative_to(stage).as_posix(), (2026, 1, 1, 0, 0, 0))
                    info.compress_type = zipfile.ZIP_DEFLATED
                    with path.open("rb") as source, archive.open(info, "w") as output:
                        shutil.copyfileobj(source, output, length=1024 * 1024)
                    size = path.stat().st_size
                    installed_bytes += size
                    allocation_bytes += ((size + 4095) // 4096) * 4096
        manifest = {"version": LOCK["version"], "protocolVersion": LOCK["protocolVersion"],
                    "platform": LOCK["platform"], "archive": package.name, "sha256": sha256(package),
                    "archiveBytes": package.stat().st_size, "installedBytes": installed_bytes,
                    "requiredFreeBytes": package.stat().st_size + allocation_bytes + 16 * 1024 * 1024}
        manifest_file = release / (basename + ".json")
        write_json(manifest_file, manifest)
        # Windows may still be inspecting the newly closed ZIP.
        for attempt in range(8):
            try:
                release.rename(out)
                break
            except PermissionError:
                if out.exists() or attempt == 7:
                    raise
                time.sleep(0.25 * (attempt + 1))
        print(json.dumps(manifest), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", required=True, type=Path)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--out", type=Path)
    target.add_argument("--fetch-only", action="store_true")
    parser.add_argument("--vc-redist", type=Path, help="Visual Studio x64 Microsoft.VC143.CRT redistributable directory")
    parser.add_argument("--offline", action="store_true", help="Require all inputs in the supplied cache")
    args = parser.parse_args()
    if sys.platform != "win32" or sys.version_info[:2] != (3, 13) or struct.calcsize("P") != 8:
        parser.error("Build with 64-bit CPython 3.13 on Windows")
    if args.out and not args.vc_redist:
        parser.error("--out requires --vc-redist")
    cache = args.cache.resolve()
    cache.mkdir(exist_ok=True, parents=True)
    inputs = [LOCK["python"], *LOCK["wheels"]]
    with ThreadPoolExecutor(max_workers=5) as pool:
        list(pool.map(lambda item: acquire(item, cache, args.offline), inputs))
    if args.out:
        build(cache, args.out.resolve(), args.vc_redist.resolve())


if __name__ == "__main__":
    main()
