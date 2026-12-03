"""Make an ordinary ZIP and a recipe for reconstructing it from verified upstream ZIP ranges."""
import base64
import csv
import gzip
import hashlib
import io
import json
from pathlib import PurePosixPath
import struct
from urllib.parse import urlsplit
import zipfile

SITE = "runtime/Lib/site-packages/"
STAMP = (2026, 1, 1, 0, 0, 0)
# Adjacent wheel members normally have only a short filename/header between them.
MAX_GAP = 4096
TARGET_BLOCK = 4 * 1024 * 1024


def digest(data):
    return hashlib.sha256(data).hexdigest()


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()


def sources_for(url):
    path = urlsplit(url).path
    if urlsplit(url).hostname == "files.pythonhosted.org":
        return ["https://repo.huaweicloud.com/repository/pypi" + path, "https://mirrors.aliyun.com/pypi" + path]
    if urlsplit(url).hostname == "www.python.org":
        suffix = path.removeprefix("/ftp/python/")
        return ["https://repo.huaweicloud.com/python/" + suffix, "https://registry.npmmirror.com/-/binary/python/" + suffix]
    return [url]


def excluded(name):
    path = PurePosixPath(name)
    return (path.match("cv2/opencv_videoio_ffmpeg*.dll") or path.match("PIL/_avif.*.pyd")
            or path.parts[0] == "numpy" and "tests" in path.parts[1:-1])


def validate_name(name):
    parts = name.split("/")
    if any(part in ("", ".", "..") or part.endswith((".", " ")) for part in parts) or any(c in name for c in '\\:*?"<>|'):
        raise ValueError(f"Invalid package member: {name}")


def payload_offset(raw, member):
    offset = member.header_offset
    if raw[offset:offset + 4] != b"PK\x03\x04" or member.flag_bits & 1 or member.compress_type not in (0, 8):
        raise ValueError(f"Unsupported upstream ZIP entry: {member.filename}")
    name_length, extra_length = struct.unpack_from("<HH", raw, offset + 26)
    return offset + 30 + name_length + extra_length


class ReleaseZip:
    def __init__(self, archive):
        self.archive = archive
        self.headers = bytearray()
        self.chunks = []
        self.origins = []
        self.members = set()
        self.installed = 0
        self.allocation = 0
        self.pending_headers = 0

    def member(self, name, size):
        validate_name(name)
        if name.casefold() in self.members:
            raise ValueError(f"Duplicate package member: {name}")
        self.members.add(name.casefold())
        self.installed += size
        self.allocation += ((size + 4095) // 4096) * 4096
        return zipfile.ZipInfo(name, STAMP)

    def copy(self, raw, entry, name, blocks):
        offset = payload_offset(raw, entry)
        info = self.member(name, entry.file_size)
        info.CRC = entry.CRC
        info.compress_size = entry.compress_size
        info.file_size = entry.file_size
        info.compress_type = entry.compress_type
        # Reuse the vendor's compressed bytes. zipfile writes the standard central directory.
        out = self.archive
        info.header_offset = out.fp.tell()
        header = info.FileHeader(False)
        out.fp.write(header)
        out.fp.write(memoryview(raw)[offset:offset + info.compress_size])
        out.filelist.append(info)
        out.NameToInfo[name] = info
        out.start_dir = out.fp.tell()
        self.headers.extend(header)
        self.pending_headers += len(header)
        if not info.compress_size:
            # A zero-byte stored file contributes just a header before the next copy.
            return
        if not blocks or offset - blocks[-1]["end"] > MAX_GAP or offset + info.compress_size - blocks[-1]["start"] > TARGET_BLOCK:
            blocks.append({"start": offset, "end": offset, "copies": []})
        block = blocks[-1]
        # Each copy consumes this many local ZIP header bytes, then verified upstream data.
        block["copies"].append([self.pending_headers, offset - block["start"], info.compress_size])
        self.pending_headers = 0
        block["end"] = offset + info.compress_size

    def source(self, artifact, raw, selected):
        index = len(self.origins)
        self.origins.append({"urls": sources_for(artifact["url"]), "size": len(raw)})
        blocks = []
        for entry, name in selected:
            self.copy(raw, entry, name, blocks)
        for block in blocks:
            start, end = block["start"], block["end"]
            self.chunks.append({"source": index, "start": start, "bytes": end - start,
                                "sha256": digest(memoryview(raw)[start:end]), "copies": block["copies"]})

    def literal(self, name, data):
        info = self.member(name, len(data))
        self.archive.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=6)


def build_recipe(source, lock, cache, result):
    artifacts = [lock["python"], *lock["wheels"], lock["vcRedist"]]
    model_digests = {SITE + "rapidocr/models/" + model["filename"]: model["sha256"] for model in lock["models"].values()}
    vc_digests = {lib["filename"]: lib["sha256"] for lib in lock["vcRedist"]["files"]}
    pinned = {**model_digests, **{"runtime/" + name: sha for name, sha in vc_digests.items()}}
    checked = set()
    notices = ["Third-party components included in this distribution", "CPython: runtime/LICENSE.txt",
               "Microsoft Visual C++ redistributable: see sources.json and https://learn.microsoft.com/cpp/windows/redistributing-visual-cpp-files",
               "PaddleOCR models and character dictionary: see RapidOCR's MODEL_LICENSES.md.",
               "See sources.json for the pinned upstream versions, URLs and SHA-256 digests.", ""]
    literals = {}
    with zipfile.ZipFile(result, "x") as output:
        recipe = ReleaseZip(output)
        for artifact in artifacts:
            raw = (cache / urlsplit(artifact["url"]).path.split("/")[-1]).read_bytes()
            if digest(raw) != artifact["sha256"]:
                raise ValueError("Unexpected archive: " + artifact["url"])
            selected = []
            with zipfile.ZipFile(io.BytesIO(raw)) as vendor:
                for entry in sorted(vendor.infolist(), key=lambda f: f.header_offset):
                    if entry.is_dir():
                        continue
                    name = entry.filename
                    if artifact is lock["vcRedist"]:
                        base = PurePosixPath(name).name
                        if base not in vc_digests or "/x64/Microsoft.VC143.CRT/" not in name:
                            continue
                        dest = "runtime/" + base
                    elif artifact is lock["python"]:
                        if name == "python313._pth":
                            continue
                        dest = "runtime/" + name
                    else:
                        if excluded(name):
                            continue
                        if ".data/" in name:
                            raise ValueError(f"Review the wheel's installation scheme: {name}")
                        dest = SITE + name
                        if name.endswith(".dist-info/RECORD"):
                            rows = list(csv.reader(io.StringIO(vendor.read(entry).decode())))
                            kept = [row for row in rows if not excluded(row[0])]
                            if len(kept) != len(rows):
                                text = io.StringIO(newline="")
                                csv.writer(text, lineterminator="\n").writerows(kept)
                                literals[dest] = text.getvalue().encode()
                                continue
                        if any(key in PurePosixPath(name).name.lower() for key in ("license", "copying", "notice", "copyright")):
                            notices.append(dest)
                    if dest in pinned:
                        if digest(vendor.read(entry)) != pinned[dest]:
                            raise ValueError(f"Invalid model or runtime library: {dest}")
                        checked.add(dest)
                    selected.append((entry, dest))
                recipe.source(artifact, raw, selected)
        if checked != set(pinned):
            raise ValueError(f"Missing model or runtime library: {set(pinned) - checked}")
        # The remaining ZIP bytes contain first-party glue, metadata and the central directory.
        trailer_start = output.start_dir
        literals["runtime/python313._pth"] = b"python313.zip\n.\nLib/site-packages\nimport site\n"
        literals["component.json"] = json_bytes({**{k: lock[k] for k in ("version", "platform", "protocolVersion")},
                                                 "executable": "runtime/python.exe", "arguments": ["-I", "-B", "worker.py"]})
        literals["sources.json"] = json_bytes(lock)
        literals["THIRD-PARTY-NOTICES.txt"] = ("\n".join(notices) + "\n").encode()
        for name in ("worker.py", "self-test.png"):
            data = (source / name).read_bytes()
            literals[name] = data.replace(b"\r\n", b"\n") if name.endswith(".py") else data
        for name, data in sorted(literals.items()):
            recipe.literal(name, data)
    with result.open("rb") as stream:
        stream.seek(trailer_start)
        recipe.headers.extend(stream.read())
    layout = {"chunks": recipe.chunks, "literals": base64.b64encode(recipe.headers).decode()}
    encoded = gzip.compress(json.dumps(layout, separators=(",", ":")).encode(), compresslevel=9, mtime=0)
    archive_bytes = result.stat().st_size
    pin = {"platform": lock["platform"], "version": lock["version"], "protocolVersion": lock["protocolVersion"],
           "archiveBytes": archive_bytes, "sha256": digest(result.read_bytes()), "installedBytes": recipe.installed,
           "requiredFreeBytes": archive_bytes + recipe.allocation + 16 * 1024 * 1024}
    return {**pin, "assembly": {"sources": recipe.origins, "layout": base64.b64encode(encoded).decode()}}
