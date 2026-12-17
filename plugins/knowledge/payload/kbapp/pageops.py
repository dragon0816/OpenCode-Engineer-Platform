"""The page's own jobs besides runs (KNOWLEDGE_PIPELINE_PAGE.md §3): index, summary, browse, card, raw-text (the
card panel's side view of a cited raw file) and settings (名稱與說明).

They answer the shapes the page codes against; failures are ``{error, params, reason}`` like run jobs.
"""

import json
import re
import uuid

from . import kbmeta
from .card import valid_id
from .chain import _latest, _mark, _marked, failure
from .commit import message, valid_run
from .header import parse_document
from .host import HostError
from .reasons import Refusal
from .tools import Index, find

INDEX_STAGE = ["kb.json", "skill/", "cards/", "raw/", ".index/"]


def _refused(refusal):
    return dict(failure(refusal.reason["code"]), reason=refusal.reason)


def index_job(job, host, request, rebuild):
    """Rebuild the index. The page stages kb.json, skill/, cards/ and .index/text/; the raw/ inventory is needed too,
    so a first job without raw/ hands over to one job with everything staged. When converting missing renditions
    reaches a job's bound (OCR pages or time, e.g. a KB with many scanned pages after a clone), the job answers
    ``next`` and the following job continues from this one's conversion output, like a run."""
    run = request.get("run") or "i" + uuid.uuid4().hex[:20]
    if not valid_run(run):
        return failure("run-invalid", detail="run")
    if not request.get("step") and not (job.repo / "raw").is_dir():
        return {"next": {"input": dict(request, step="build", run=run), "stage": INDEX_STAGE}}
    seq = int(request.get("seq") or 0)
    marked, _ = _marked(job, run)
    _mark(job, run, "convert", seq)
    result = rebuild(job, host, {"head": request.get("expectedHead"), "run": run,
                                 "previous": _latest(marked, "convert")})
    if result.get("error"):
        return failure(result["error"])
    if not result.get("done", True):
        following = dict(request, step="build", run=run, seq=seq + 1, expectedHead=result.get("head"))
        return {"next": {"input": following, "stage": INDEX_STAGE}}
    built = result.get("index") or {}
    if not built.get("ok"):
        return failure(built.get("error") or "index-unavailable")
    return {"summary": {"kind": "index", "builtFrom": built["builtFrom"], "cards": built["cards"],
                        "converted": len(result.get("converted", [])), "rejected": result.get("rejected", [])}}


def summary_job(job, host, request):
    try:
        summary = json.loads((job.repo / ".index" / "summary.json").read_text(encoding="utf-8"))
        return {"cards": summary["cards"], "raw": summary["raw"], "builtFrom": summary["built_from"]}
    except (OSError, ValueError, KeyError, TypeError):
        return failure("index-unavailable")


def browse_job(job, host, request):
    try:
        index = Index(job)
    except Refusal as refusal:
        return _refused(refusal)
    try:
        args = {"kb": "", "tags": request.get("tags") or {}}
        if request.get("title"):
            args["title"] = request["title"]
        if request.get("cursor"):
            args["cursor"] = request["cursor"]
        answer = find(index, args, None)
        db = index.db
        meta = dict(db.execute("SELECT key, value FROM meta").fetchall())
        vocabulary = []
        for (name,) in db.execute("SELECT name FROM vocabulary WHERE kind = 'tag' AND value = '' ORDER BY rowid"):
            declared = [row[0] for row in db.execute(
                "SELECT value FROM vocabulary WHERE kind = 'tag' AND name = ? AND value != '' ORDER BY rowid", (name,))]
            counts = dict(db.execute("SELECT t.value, COUNT(DISTINCT ct.card_id) FROM tags t JOIN card_tags ct "
                                     "ON ct.tag_id = t.id WHERE t.name = ? GROUP BY t.value", (name,)).fetchall())
            values = declared + sorted(value for value in counts if value not in declared)
            vocabulary.append({"name": name, "values": [{"value": value, "count": counts.get(value, 0)}
                                                        for value in values]})
        result = {
            "builtFrom": index.built_from, "skill": {"name": meta.get("skill_name", "")},
            "counts": {"cards": db.execute("SELECT COUNT(*) FROM cards").fetchone()[0],
                       "raw": db.execute("SELECT COUNT(*) FROM raw").fetchone()[0]},
            "vocabulary": vocabulary,
            "cards": [{"id": item["id"], "title": item["title"], "tags": item["tags"]} for item in answer["cards"]],
            "next": answer.get("next"),
        }
        head = request.get("head")
        if head and head != index.built_from:
            result["stale"] = True
        return result
    except Refusal as refusal:
        return _refused(refusal)
    finally:
        index.close()


def card_job(job, host, request):
    card_id = request.get("id")
    if not valid_id(card_id):
        return failure("card-not-found")
    try:
        index = Index(job)
    except Refusal as refusal:
        return _refused(refusal)
    try:
        db = index.db
        row = db.execute("SELECT * FROM cards WHERE id = ?", (card_id,)).fetchone()
        if row is None:
            return failure("card-not-found", {"id": card_id})
        try:
            header, _, _ = parse_document(row["body"])
        except Refusal:
            header = {}
        tags = index.tags_of([card_id])[card_id]
        relations = [{"type": r["type"], "card": r["to_id"], "title": r["title"], "direction": "out",
                      "resolved": bool(r["resolved"])} for r in db.execute(
            "SELECT r.type, r.to_id, r.resolved, c.title FROM relations r LEFT JOIN cards c ON c.id = r.to_id "
            "WHERE r.from_id = ? ORDER BY r.type, r.to_id", (card_id,))]
        relations += [{"type": r["type"], "card": r["from_id"], "title": r["title"], "direction": "in",
                       "resolved": True} for r in db.execute(
            "SELECT r.type, r.from_id, c.title FROM relations r JOIN cards c ON c.id = r.from_id "
            "WHERE r.to_id = ? ORDER BY r.type, r.from_id", (card_id,))]
        for item in relations:
            if item["title"] is None:
                del item["title"]
        sections = [{"name": r["name"], "body": r["body"]} for r in db.execute(
            "SELECT name, body FROM sections WHERE card_id = ? ORDER BY ord", (card_id,))]
        raw = []
        for r in db.execute("SELECT cr.n, cr.raw_path, cr.locator, w.sha256 FROM card_raw cr JOIN raw w "
                            "ON w.path = cr.raw_path WHERE cr.card_id = ? ORDER BY cr.n", (card_id,)):
            item = {"n": r["n"], "sha256": r["sha256"], "path": r["raw_path"],
                    "name": r["raw_path"].rsplit("/", 1)[-1]}
            if r["locator"]:
                item["locator"] = r["locator"]
            raw.append(item)
        return {"id": card_id, "title": row["title"], "origin": row["origin"], "tags": tags,
                "relations": relations, "sections": sections, "raw": raw,
                "header": header}
    finally:
        index.close()


RAW_WINDOW = 40000  # characters of a rendition the side view shows at once (within the worker frame)
SHA256 = re.compile(r"[0-9a-f]{64}")
WORD = re.compile(r"\S+")


def locate(text, quote):
    """(start, end) of ``quote`` in ``text`` with any run of white space matching any other, else None. A long quote
    is located by its first 40 words."""
    words = WORD.findall(quote)[:40]
    if not words:
        return None
    match = re.search(r"\s+".join(re.escape(word) for word in words), text)
    return (match.start(), match.end()) if match else None


def raw_text_job(job, host, request):
    """The text rendition of one raw file for the card panel's side view (read-only). The page stages
    ``.index/text/<sha256>.txt`` and sends the card's quotes; the answer is a window of the text around the first
    quote found, with the ranges of every quote found in it: ``{sha256, text, offset, length, marks: [[start, end]],
    found}``. ``found`` is false when no quote could be located (the window is then the start of the text)."""
    sha = request.get("sha256")
    if not isinstance(sha, str) or not SHA256.fullmatch(sha):
        return failure("run-invalid", detail="sha256")
    path = job.repo / ".index" / "text" / (sha + ".txt")
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return failure("text-unavailable")
    quotes = [quote for quote in request.get("quotes") or [] if isinstance(quote, str)][:50]
    ranges = sorted(filter(None, (locate(text, quote) for quote in quotes)))
    start = 0
    if ranges:
        start = max(0, ranges[0][0] - 2000)
        newline = text.rfind("\n", 0, start)
        start = newline + 1 if newline >= 0 and start - newline < 500 else start
    window = text[start:start + RAW_WINDOW]
    marks = [[begin - start, end - start] for begin, end in ranges
             if begin >= start and end <= start + len(window)]
    return {"sha256": sha, "text": window, "offset": start, "length": len(text), "marks": marks,
            "found": bool(marks)}


def settings_job(job, host, request):
    """設定 → 名稱與說明: write the new title and about into kb.json and commit it (``Kind: settings``). The page then
    updates core's record with ``repo.update`` and rebuilds the index, whose summary carries the title."""
    run = request.get("run") or "s" + uuid.uuid4().hex[:20]
    if not valid_run(run):
        return failure("run-invalid", detail="run")
    kb = kbmeta.load(job.repo / "kb.json")
    checked = kbmeta.new(kb["id"], request.get("title"), request.get("about", ""), kb.get("created", ""))
    if (checked["title"], checked["about"]) == (kb["title"], kb["about"]):
        return {"changed": False, "head": request.get("expectedHead")}
    kb.update(title=checked["title"], about=checked["about"])
    job.clear_out_repo()
    job.write_out("kb.json", kbmeta.dump(kb))
    text = message("settings", run, "Rename knowledge base to " + checked["title"])
    try:
        reply = host.call("repo.apply", message=text, expectedHead=request.get("expectedHead"))
    except HostError as error:
        return failure(error.code)
    return {"changed": True, "head": reply.get("head") if isinstance(reply, dict) else None,
            "title": checked["title"], "about": checked["about"]}
