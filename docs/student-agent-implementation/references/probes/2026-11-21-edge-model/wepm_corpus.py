"""Import the existing frozen learning corpus into the local test assistant."""
from contextlib import closing
from datetime import datetime
from hashlib import sha256
import json
from pathlib import Path
import sqlite3
import struct
import tempfile


def write_atomic(target, content):
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as output:
        staged = Path(output.name)
        try:
            output.write(content)
        except BaseException:
            output.close()
            staged.unlink(missing_ok=True)
            raise
    try:
        staged.replace(target)
    finally:
        staged.unlink(missing_ok=True)


def publish_pages(directory, pages):
    for name, page in pages.items():
        write_atomic(directory / name, page.encode("utf-8"))


def prepare_index(dashboard, source):
    if dashboard.INDEX_FILE.is_file():
        return
    photos = dashboard.AGENT_DIR / "photos"
    photos.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True)) as con:
        con.row_factory = sqlite3.Row
        docs = {d["id"]: d for d in con.execute("SELECT * FROM documents ORDER BY id")}
        encoders = list(con.execute("SELECT DISTINCT encoder FROM embeddings"))
        if len(encoders) != 1 or not docs:
            raise ValueError("Expected a complete, single-encoder learning corpus")
        items = []
        for row in con.execute("SELECT * FROM embeddings WHERE dimension = ? ORDER BY document_id", (dashboard.AGENT_DIM,)):
            doc = docs[row["document_id"]]
            image = doc["modality"] == "image"
            raw = doc["image_png"] if image else f'{doc["title"]}\n{doc["body"]}'.encode()
            if sha256(raw).hexdigest() != row["input_sha256"]:
                raise ValueError("Embedding does not match its source")
            record = {k: doc[k] for k in ("id", "title", "scope", "revision", "stage", "source_id")}
            record.update(kind="photo" if image else "note", text=doc["body"])
            if image:
                name = doc["id"] + ".png"
                if Path(name).name != name:
                    raise ValueError("Invalid corpus photo name")
                write_atomic(photos / name, raw)
                record["image"] = "photos/" + name
                record["text"] = docs[json.loads(doc["payload"])["text_receipt"]]["body"]
            item = {k: record[k] for k in ("id", "kind", "title", "text", "image") if k in record}
            item.update(meta=record, vector=struct.unpack(f"<{dashboard.AGENT_DIM}f", row["vector_f32"]),
                        embed_seconds=row["seconds"])
            items.append(item)
    if {i["id"] for i in items} != set(docs):
        raise ValueError("Incomplete source index")
    index = {"count": len(items), "dim": dashboard.AGENT_DIM, "built": datetime.now().isoformat(timespec="seconds"),
             "model": encoders[0][0], "items": items}
    for path, data in ((dashboard.AGENT_DIR / "ledger.json", {"records": []}),
                       (dashboard.AGENT_DIR / "memories.json", {"memories": [i["meta"] for i in items]}),
                       (dashboard.INDEX_FILE, index)):
        write_atomic(path, json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode())
