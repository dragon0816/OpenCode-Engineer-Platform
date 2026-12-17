"""``kb.json``, the KB's own description (design §3.1)."""

import json
import re

from .card import valid_id
from .reasons import Refusal
from .text import one_line

FORMAT = "oep.kb/1"
SHA256 = re.compile(r"[0-9a-f]{64}")
GITIGNORE = ".index/\n"


def new(kb_id, title, about, created):
    if not valid_id(kb_id):
        raise Refusal("run-invalid", detail="the KB id")
    if not one_line(title, 1, 200):
        raise Refusal("run-invalid", detail="the KB title")
    if about and not one_line(about, 0, 500):
        raise Refusal("run-invalid", detail="the KB description")
    return {"format": FORMAT, "id": kb_id, "title": title.strip(), "about": (about or "").strip(),
            "created": created, "skillRaw": []}


def load(path):
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise Refusal("run-invalid", detail="kb.json is missing or not valid") from None
    if not isinstance(data, dict) or data.get("format") != FORMAT or not valid_id(data.get("id")):
        raise Refusal("run-invalid", detail="kb.json is not oep.kb/1")
    raw = data.get("skillRaw", [])
    if not isinstance(raw, list) or not all(isinstance(item, str) and SHA256.fullmatch(item) for item in raw):
        raise Refusal("run-invalid", detail="kb.json skillRaw")
    data["skillRaw"] = raw
    data.setdefault("title", data["id"])
    data.setdefault("about", "")
    return data


def dump(data):
    ordered = {key: data[key] for key in ("format", "id", "title", "about", "created", "skillRaw") if key in data}
    ordered["skillRaw"] = sorted(set(data.get("skillRaw", [])))
    return json.dumps(ordered, ensure_ascii=False, indent=2) + "\n"
