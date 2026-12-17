"""Answers of the agent query tools (design §5). They only retrieve.

A tool job gets ``{tool, args, kb, head}`` and, staged read-only, that KB's ``.index/index.sqlite`` (``oep_kb_list``:
the ``.index/summary.json`` of every granted KB). ``oep_kb_read_raw`` reads one page of a text rendition with
``repo.read``. No Git, no conversion and no write happen in a tool job.

**Paging, not limits.** Every answer is cut into pages whose JSON (as the worker frame encodes it, ASCII-escaped) stays
within ``PAGE_BYTES``, below the 256 KiB worker frame; the agent asks for more with ``next``. No count limit is added.
"""

import base64
import binascii
import json
import re
import unicodedata

from .card import valid_id
from .db import connect_readonly
from .header import parse_document
from .host import HostError
from .reasons import Refusal, reason
from .text import norm

PAGE_BYTES = 64 * 1024
SHA256 = re.compile(r"[0-9a-f]{64}")
CURSOR = re.compile(r"v1\.([A-Za-z0-9_-]{1,200})")


def size(value):
    return len(json.dumps(value, ensure_ascii=True, separators=(",", ":")))


def make_cursor(offset, scope):
    data = json.dumps({"o": offset, "s": scope}, separators=(",", ":")).encode("ascii")
    return "v1." + base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def read_cursor(cursor, scope):
    """The offset in a cursor made for ``scope`` (the index commit or the raw file); 0 without a cursor."""
    if cursor is None:
        return 0
    match = CURSOR.fullmatch(cursor) if isinstance(cursor, str) else None
    try:
        data = json.loads(base64.urlsafe_b64decode(match.group(1) + "=" * (-len(match.group(1)) % 4)))
    except (AttributeError, ValueError, binascii.Error):
        raise Refusal("tool-cursor") from None
    if not isinstance(data, dict) or data.get("s") != scope or not isinstance(data.get("o"), int) or data["o"] < 0:
        raise Refusal("tool-cursor")
    return data["o"]


def _fold(value):
    return unicodedata.normalize("NFC", value or "").casefold()


class Index:
    def __init__(self, job):
        path = job.repo / ".index" / "index.sqlite"
        if not path.is_file():
            raise Refusal("index-unavailable", detail="the index has not been built")
        try:
            self.db = connect_readonly(path)
            self.db.create_function("kb_fold", 1, _fold, deterministic=True)
            meta = dict(self.db.execute("SELECT key, value FROM meta").fetchall())
        except Exception:
            raise Refusal("index-unavailable", detail="the index cannot be read") from None
        if meta.get("format") != "oep.kb-index/1":
            raise Refusal("index-unavailable", detail="unknown index format")
        self.built_from = meta.get("built_from", "")

    def close(self):
        self.db.close()

    def tags_of(self, ids):
        result = {card_id: {} for card_id in ids}
        if not ids:
            return result
        marks = ",".join("?" * len(ids))
        for row in self.db.execute(f"SELECT ct.card_id, t.name, t.value FROM card_tags ct JOIN tags t ON t.id = ct.tag_id "
                                   f"WHERE ct.card_id IN ({marks}) ORDER BY t.name, t.id", ids):
            result[row["card_id"]].setdefault(row["name"], []).append(row["value"])
        return result


def _staleness(answer, built_from, head):
    if head and built_from != head:
        answer["index"] = {"builtFrom": built_from, "head": head, "stale": True,
                           "note": f"The index reflects commit {built_from[:12] or '(none)'}, not the current "
                                   f"{head[:12]}; the KB page rebuilds it when opened."}
    return answer


def _error(refusal):
    return {"error": refusal.reason["code"], "message": refusal.reason["en"], "reason": refusal.reason}


def _arguments(args, allowed, required=()):
    if not isinstance(args, dict):
        raise Refusal("tool-args", detail="arguments must be an object")
    for key in args:
        if key not in allowed:
            raise Refusal("tool-args", detail=f"unknown argument {key}")
    for key in required:
        if key not in args:
            raise Refusal("tool-args", detail=f"missing {key}")


def find(index, args, head):
    _arguments(args, ("kb", "tags", "related", "title", "cursor"), ("kb",))
    where = []
    params = []
    tags = args.get("tags") or {}
    if not isinstance(tags, dict):
        raise Refusal("tool-args", detail="tags must map tag names to lists of values")
    for name, values in sorted(tags.items()):
        values = [values] if isinstance(values, str) else values
        if not isinstance(values, list) or not all(isinstance(value, str) for value in values):
            raise Refusal("tool-args", detail=f"the values of tag {name} must be strings")
        values = sorted({norm(value) for value in values})
        sql = "EXISTS (SELECT 1 FROM card_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.card_id = c.id AND t.name = ?"
        params.append(name)
        if values:
            sql += " AND t.value IN (" + ",".join("?" * len(values)) + ")"
            params += values
        where.append(sql + ")")
    direction = None
    related = args.get("related")
    if related is not None:
        if not isinstance(related, dict) or not isinstance(related.get("card"), str) or \
                set(related) - {"card", "type"} or not isinstance(related.get("type", ""), str):
            raise Refusal("tool-args", detail="related needs card and an optional type")
        type_sql = " AND type = ?" if related.get("type") else ""
        type_params = [related["type"]] if related.get("type") else []
        out_sql = f"EXISTS (SELECT 1 FROM relations WHERE from_id = c.id AND to_id = ?{type_sql})"
        in_sql = f"EXISTS (SELECT 1 FROM relations WHERE from_id = ? AND to_id = c.id{type_sql})"
        direction = (out_sql, in_sql, [related["card"]] + type_params)
        where.append(f"({out_sql} OR {in_sql})")
        params += direction[2] * 2
    title = args.get("title")
    if title is not None:
        if not isinstance(title, str):
            raise Refusal("tool-args", detail="title must be text")
        for word in _fold(title).split():
            where.append("instr(kb_fold(c.title), ?) > 0")
            params.append(word)
    offset = read_cursor(args.get("cursor"), index.built_from)
    select = "SELECT c.id, c.title, c.summary"
    select_params = []
    if direction:
        select += f", {direction[0]} AS out_rel, {direction[1]} AS in_rel"
        select_params = direction[2] * 2
    sql = select + " FROM cards c" + (" WHERE " + " AND ".join(where) if where else "") + \
        " ORDER BY c.title COLLATE NOCASE, c.id LIMIT ? OFFSET ?"
    answer = {"kb": args["kb"], "cards": []}
    taken = 0
    more = False
    batch = 50
    while True:
        rows = index.db.execute(sql, select_params + params + [batch + 1, offset + taken]).fetchall()
        tags = index.tags_of([row["id"] for row in rows])
        for row in rows[:batch]:
            item = {"id": row["id"], "title": row["title"], "tags": tags[row["id"]], "summary": row["summary"]}
            if direction:
                item["direction"] = "both" if row["out_rel"] and row["in_rel"] else "out" if row["out_rel"] else "in"
            if answer["cards"] and size(answer) + size(item) + 200 > PAGE_BYTES:
                more = True
                break
            answer["cards"].append(item)
            taken += 1
        if more or len(rows) <= batch:
            break
    if more:
        answer["next"] = make_cursor(offset + taken, index.built_from)
    return _staleness(answer, index.built_from, head)


def _fit_text(answer, key, text, start):
    """Put the longest slice text[start:end] into answer[key] that keeps the page within PAGE_BYTES."""
    room = PAGE_BYTES - size(answer) - 300
    low, high = 0, len(text) - start
    while low < high:
        middle = (low + high + 1) // 2
        if size(text[start:start + middle]) <= room:
            low = middle
        else:
            high = middle - 1
    end = start + max(low, min(1, len(text) - start))
    answer[key] = text[start:end]
    return end


def read_card(index, args, head):
    _arguments(args, ("kb", "id", "cursor"), ("kb", "id"))
    card_id = args["id"]
    if not valid_id(card_id):
        raise Refusal("tool-args", detail="id")
    row = index.db.execute("SELECT * FROM cards WHERE id = ?", (card_id,)).fetchone()
    if row is None:
        raise Refusal("card-not-found", id=card_id)
    offset = read_cursor(args.get("cursor"), index.built_from + ":" + card_id)
    answer = {"kb": args["kb"], "id": card_id}
    if offset == 0:
        try:
            header, _, _ = parse_document(row["body"])
        except Refusal:
            header = {}
        answer["title"] = row["title"]
        answer["origin"] = row["origin"]
        answer["header"] = header
        answer["related"] = {
            "out": [{"type": r["type"], "id": r["to_id"], "title": r["title"]} for r in index.db.execute(
                "SELECT r.type, r.to_id, c.title FROM relations r LEFT JOIN cards c ON c.id = r.to_id "
                "WHERE r.from_id = ? ORDER BY r.type, r.to_id", (card_id,))],
            "in": [{"type": r["type"], "id": r["from_id"], "title": r["title"]} for r in index.db.execute(
                "SELECT r.type, r.from_id, c.title FROM relations r JOIN cards c ON c.id = r.from_id "
                "WHERE r.to_id = ? ORDER BY r.type, r.from_id", (card_id,))],
        }
        answer["raw"] = [{"n": r["n"], "path": r["raw_path"], "sha256": r["sha256"], "locator": r["locator"],
                          "mediaType": r["media_type"], "text": r["text_chars"] is not None}
                         for r in index.db.execute(
                             "SELECT cr.n, cr.raw_path, cr.locator, w.sha256, w.media_type, w.text_chars FROM card_raw cr "
                             "JOIN raw w ON w.path = cr.raw_path WHERE cr.card_id = ? ORDER BY cr.n", (card_id,))]
    text = row["body"]
    if offset > len(text):
        raise Refusal("tool-cursor")
    end = _fit_text(answer, "text", text, offset)
    if end < len(text):
        answer["next"] = make_cursor(end, index.built_from + ":" + card_id)
    return _staleness(answer, index.built_from, head)


def _complete_utf8(data):
    """Cut an incomplete UTF-8 sequence off the end of a byte range."""
    for cut in range(0, 4):
        try:
            return data[:len(data) - cut].decode("utf-8"), len(data) - cut
        except UnicodeDecodeError:
            continue
    raise Refusal("index-unavailable", detail="the text rendition is not UTF-8")


def read_raw(index, host, args, head):
    _arguments(args, ("kb", "sha256", "path", "cursor"), ("kb",))
    if ("sha256" in args) == ("path" in args):
        raise Refusal("tool-args", detail="give sha256 or path")
    if "sha256" in args:
        if not isinstance(args["sha256"], str) or not SHA256.fullmatch(args["sha256"]):
            raise Refusal("tool-args", detail="sha256")
        row = index.db.execute("SELECT * FROM raw WHERE sha256 = ?", (args["sha256"],)).fetchone()
        ref = args["sha256"][:12]
    else:
        row = index.db.execute("SELECT * FROM raw WHERE path = ?", (str(args["path"]),)).fetchone()
        ref = str(args["path"])[:200]
    if row is None:
        raise Refusal("raw-not-found", ref=ref)
    if row["text_chars"] is None:
        raise Refusal("text-unavailable")
    sha = row["sha256"]
    offset = read_cursor(args.get("cursor"), sha[:16])
    answer = {"kb": args["kb"], "path": row["path"], "sha256": sha, "mediaType": row["media_type"], "text": ""}
    # repo.read returns one byte range per call (core chooses its size); read until the page is full or the file ends.
    position = offset
    total = 0
    collected = ""
    pending = b""
    while True:
        try:
            reply = host.call("repo.read", path=".index/text/" + sha + ".txt", offset=position)
        except HostError as error:
            raise Refusal("index-unavailable", detail="the text rendition cannot be read (" + error.code + ")") from None
        data = base64.b64decode(reply.get("base64", ""))
        total = int(reply.get("size", position + len(data)))
        if not data:
            break
        text, used = _complete_utf8(pending + data)
        pending = (pending + data)[used:]
        position += len(data)
        collected += text
        if size(collected) + size(answer) + 300 > PAGE_BYTES or position >= total:
            break
    end = _fit_text(answer, "text", collected, 0)
    consumed = len(collected[:end].encode("utf-8"))
    answer["offset"] = offset
    if offset + consumed < total:
        answer["next"] = make_cursor(offset + consumed, sha[:16])
    answer["bytes"] = total
    return _staleness(answer, index.built_from, head)


def list_kbs(job, request):
    args = request.get("args") or {}
    _arguments(args, ("cursor",))
    # Core's tool job input (design §6.2.2): ``repositories: [{id, title, about, head}]`` for a ``granted`` tool.
    kbs = request.get("repositories")
    if kbs is None:
        folder = job.inputs / "repos"
        kbs = [{"id": entry.name} for entry in sorted(folder.iterdir())] if folder.is_dir() else []
    kbs = [item for item in kbs if isinstance(item, dict) and item.get("id")]
    offset = read_cursor(args.get("cursor"), "list")
    answer = {"kbs": []}
    taken = 0
    for item in kbs[offset:]:
        kb_id = item.get("id")
        entry = {"id": kb_id, "title": item.get("title"), "about": item.get("about")}
        try:
            summary = json.loads(job.summary(kb_id).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            summary = None
        if summary is None:
            entry["error"] = reason("index-unavailable", detail="the index has not been built")["en"]
        else:
            entry["title"] = entry["title"] or summary.get("title")
            entry["about"] = entry["about"] if entry["about"] is not None else summary.get("about", "")
            entry.update({"cards": summary.get("cards", 0), "tags": summary.get("tags", []),
                          "relations": summary.get("relations", []), "sections": summary.get("sections", [])})
            if item.get("head") and summary.get("built_from") != item["head"]:
                entry["stale"] = True
        if answer["kbs"] and size(answer) + size(entry) + 200 > PAGE_BYTES:
            answer["next"] = make_cursor(offset + taken, "list")
            break
        answer["kbs"].append(entry)
        taken += 1
    return answer


def answer(job, host, request):
    """Run one tool call. Errors are answers too (``{error, message}``), so the agent can read the reason."""
    tool = request.get("tool")
    args = request.get("args") or {}
    try:
        if tool == "oep_kb_list":
            return list_kbs(job, request)
        if tool not in ("oep_kb_find", "oep_kb_read_card", "oep_kb_read_raw"):
            raise Refusal("tool-args", detail="unknown tool")
        # Core names the KB as ``repository`` (design §6.2.2); the agent's own argument is ``kb``.
        if isinstance(args, dict) and "kb" not in args and request.get("repository"):
            args = dict(args, kb=request["repository"])
        index = Index(job)
        try:
            if tool == "oep_kb_find":
                return find(index, args, request.get("head"))
            if tool == "oep_kb_read_card":
                return read_card(index, args, request.get("head"))
            return read_raw(index, host, args, request.get("head"))
        finally:
            index.close()
    except Refusal as refusal:
        return _error(refusal)
