"""Build the Windows x64 offline ZIP and its direct-download recipe from pinned vendor packages."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlsplit
from urllib.request import urlopen

from recipe import build_recipe, json_bytes, sources_for
from verify import unpack

SOURCE = Path(__file__).resolve().parent
LOCK = json.loads((SOURCE / "win-x64.lock.json").read_text(encoding="utf-8"))


def file_digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def acquire(artifact, cache, offline):
    url = artifact["url"]
    dest = cache / urlsplit(url).path.split("/")[-1]
    if dest.is_file() and file_digest(dest) == artifact["sha256"]:
        return
    if offline:
        raise ValueError(f"Missing or invalid cached input: {dest.name}")
    last_error = None
    for address in dict.fromkeys([*sources_for(url), url]):
        with tempfile.NamedTemporaryFile(dir=cache, suffix=".part", delete=False) as output:
            partial = Path(output.name)
        try:
            with urlopen(address, timeout=45) as response, partial.open("wb") as output:
                shutil.copyfileobj(response, output, length=1024 * 1024)
            if file_digest(partial) != artifact["sha256"]:
                raise ValueError(f"Checksum mismatch for {dest.name}")
            os.replace(partial, dest)
            return
        except (OSError, ValueError) as error:
            last_error = error
        finally:
            partial.unlink(missing_ok=True)
    raise ValueError(f"No verified source for {dest.name}") from last_error


def build(cache, out, recipe_path):
    if out.exists():
        raise FileExistsError("Choose a new output directory")
    out.parent.mkdir(parents=True, exist_ok=True)
    basename = f"xunjie-ocr-{LOCK['platform']}-{LOCK['version']}"
    with tempfile.TemporaryDirectory(prefix=".ocr-", dir=out.parent) as temporary:
        work = Path(temporary)
        release = work / "release"
        release.mkdir()
        archive = release / (basename + ".zip")
        recipe = build_recipe(SOURCE, LOCK, cache, archive)
        manifest = {k: v for k, v in recipe.items() if k != "assembly"}
        manifest["archive"] = archive.name
        metadata = release / (basename + ".json")
        metadata.write_bytes(json_bytes(manifest))
        component = work / "component"
        unpack(metadata, component)
        subprocess.run([str(component / "runtime/python.exe"), "-I", "-B", str(component / "worker.py"), "--self-test"],
                       cwd=component, check=True, timeout=120)
        for attempt in range(8):
            try:
                release.rename(out)
                break
            except PermissionError:
                if out.exists() or attempt == 7:
                    raise
                time.sleep(2 ** attempt / 100)
        if recipe_path:
            recipe_path.write_bytes(json_bytes(recipe))
        print(json.dumps(manifest), flush=True)


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--cache", required=True, type=Path)
    target = args.add_mutually_exclusive_group(required=True)
    target.add_argument("--out", type=Path)
    target.add_argument("--fetch-only", action="store_true")
    args.add_argument("--offline", action="store_true")
    args.add_argument("--vc-redist", type=Path, help="Optionally verify a local copy of the pinned CRT files")
    args.add_argument("--write-recipe", type=Path, help="Update the client recipe after the built-in self-test")
    opts = args.parse_args()
    if opts.out and sys.platform != "win32":
        args.error("Build and self-test the release on Windows x64")
    if opts.vc_redist:
        for lib in LOCK["vcRedist"]["files"]:
            if file_digest(opts.vc_redist / lib["filename"]) != lib["sha256"]:
                raise ValueError("Unexpected Visual C++ redistributable")
    cache = opts.cache.resolve()
    cache.mkdir(exist_ok=True, parents=True)
    with ThreadPoolExecutor(max_workers=5) as pool:
        list(pool.map(lambda item: acquire(item, cache, opts.offline), [LOCK["python"], *LOCK["wheels"], LOCK["vcRedist"]]))
    if opts.out:
        build(cache, opts.out.resolve(), opts.write_recipe)


if __name__ == "__main__":
    main()
