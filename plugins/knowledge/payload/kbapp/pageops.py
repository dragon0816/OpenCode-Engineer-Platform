"""The page's own jobs besides runs (KNOWLEDGE_PIPELINE_PAGE.md §3): index, summary, browse, card, raw-text (the
card panel's side view of a cited raw file) and settings (名稱與說明).

They answer the shapes the page codes against; failures are ``{error, params, reason}`` like run jobs.
"""

import base64
import json
import re
import uuid

from . import bench, kbmeta, selection
from .dbview import ANSWER_BYTES, cut_text, size
from .card import check_card, valid_id
from .chain import _latest, _mark, _marked, failure, page_reason
from .commit import message, valid_run
from .header import parse_document
from .host import HostError
from .place import existing_cards
from .rawname import shown_name
from .reasons import Refusal, reason
from .skill import parse_skill
from .tools import Index, find

INDEX_STAGE = ["kb.json", "skill/", "cards/", "raw/", ".index/", "selection.json"]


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
        if isinstance(request.get("related"), dict):  # ④ 資料庫: the cards related to one card (relations filter)
            args["related"] = {key: value for key, value in request["related"].items() if key in ("card", "type") and value}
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
            "relations": [row[0] for row in db.execute(
                "SELECT name FROM vocabulary WHERE kind = 'relation' ORDER BY rowid")],
            "cards": [{"id": item["id"], "title": item["title"], "tags": item["tags"]} for item in answer["cards"]],
            "next": answer.get("next"),
        }
        head = request.get("head")
        if head and head != index.built_from:
            result["stale"] = True
        if request.get("questions"):
            # 1.0.6 (field test: stage 5 waited 30–60 s for its own jobs): the browse that follows every change also
            # brings the question set's first page (questions.json is staged with it), so opening 測試 needs no job;
            # a larger set continues with ``questions`` from ``next``.
            questions, skipped = bench.load(job.repo)
            result["questionSet"] = bench.question_page(questions, skipped, 0, bench.BUNDLED_BYTES)
        return result
    except Refusal as refusal:
        return _refused(refusal)
    finally:
        index.close()


def _unindexed_card(job, index, card_id):
    """A card left out of the index (選用) read from its staged file ``cards/<id>.md``, for the read-only panel."""
    path = job.repo / "cards" / (card_id + ".md")
    try:
        header, body, _ = parse_document(path.read_bytes())
    except (OSError, Refusal):
        return failure("card-not-found", {"id": card_id})
    from .card import split_sections
    _, sections = split_sections(body)
    paths = {row[0]: row[1] for row in index.db.execute("SELECT sha256, path FROM raw")}
    raw = []
    for number, item in enumerate(header.get("raw") if isinstance(header.get("raw"), list) else [], 1):
        if isinstance(item, dict) and isinstance(item.get("sha256"), str):
            entry = {"n": number, "sha256": item["sha256"], "path": paths.get(item["sha256"], item.get("path") or "")}
            entry["name"] = shown_name(str(entry["path"]))
            if isinstance(item.get("locator"), str) and item["locator"]:
                entry["locator"] = item["locator"]
            raw.append(entry)
    tags = header.get("tags") if isinstance(header.get("tags"), dict) else {}
    relations = [{"type": item.get("type"), "card": item.get("card"), "direction": "out", "resolved": False}
                 for item in header.get("relations") or [] if isinstance(item, dict)]
    return fit_card({"id": card_id, "title": header.get("title") or card_id, "origin": header.get("origin") or "import",
                     "tags": {name: values for name, values in tags.items() if isinstance(values, list)},
                     "relations": relations,
                     "sections": [{"name": name, "body": text.strip("\n")} for name, text, _ in sections],
                     "raw": raw, "header": header, "used": False})


def fit_card(card, budget=ANSWER_BYTES):
    """A card answer within ``budget`` bytes as the worker frame counts them (1.0.6 second review #3).

    A card that fits is answered as it is. Otherwise its parsed header (the page does not show it) is left out; when
    that is enough, nothing else changes. Then the section bodies are cut in order, each to what is left, and the
    answer says so: ``cut`` (the characters of the whole bodies) and ``file`` (``cards/<id>.md``, which the page offers
    to open in full). When even the title, tags, relations and raw files leave no room, ``stripped`` is set and only
    the id, title and file are answered."""
    if size(card) <= budget:
        return card
    card = dict(card, header={})
    if size(card) <= budget:  # the header alone: nothing the page shows was cut
        return card
    card["cut"] = sum(len(section["body"]) for section in card["sections"])
    card["file"] = "cards/" + card["id"] + ".md"
    sections = card["sections"]
    card["sections"] = [dict(section, body="") for section in sections]
    left = budget - size(card)
    if left < 0:
        stripped = {"id": card["id"], "title": card["title"], "origin": card.get("origin"), "stripped": True,
                    "file": card["file"]}
        if "used" in card:
            stripped["used"] = card["used"]
        return stripped
    for index, section in enumerate(sections):
        body = cut_text(section["body"], left + 2)  # the empty body ("", 2 bytes) is counted already
        card["sections"][index]["body"] = body
        left -= size(body) - 2
        if left <= 0:
            break
    return card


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
            return _unindexed_card(job, index, card_id)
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
                    "name": shown_name(r["raw_path"])}
            if r["locator"]:
                item["locator"] = r["locator"]
            raw.append(item)
        return fit_card({"id": card_id, "title": row["title"], "origin": row["origin"], "tags": tags,
                         "relations": relations, "sections": sections, "raw": raw,
                         "header": header})
    finally:
        index.close()


RAW_WINDOW = 40000  # characters of a rendition the side view shows at once (within the worker frame)
RAW_BYTES = 120 * 1024  # the window as the frame counts it (ASCII-escaped JSON)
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


def merge_ranges(ranges):
    """Sorted, non-overlapping ``[start, end]`` ranges: overlapping, nested or touching ranges become one, so the page
    marks every character of the text once."""
    merged = []
    for start, end in sorted((int(start), int(end)) for start, end in ranges):
        if end <= start:
            continue
        if merged and start <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], end)
        else:
            merged.append([start, end])
    return merged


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
    ranges = merge_ranges(filter(None, (locate(text, quote) for quote in quotes)))
    start = 0
    if ranges:
        start = max(0, ranges[0][0] - 2000)
        newline = text.rfind("\n", 0, start)
        start = newline + 1 if newline >= 0 and start - newline < 500 else start
    window = text[start:start + RAW_WINDOW]
    # 1.0.6 (review B1): the frame counts JSON with non-ASCII escaped; 40000 CJK characters are 240 KB there.
    while len(json.dumps(window, ensure_ascii=True)) > RAW_BYTES:
        window = window[:len(window) * 3 // 4]
    marks = [[begin - start, end - start] for begin, end in ranges
             if begin >= start and end <= start + len(window)]
    return {"sha256": sha, "text": window, "offset": start, "length": len(text), "marks": marks,
            "found": bool(marks)}


def raw_bytes_job(job, host, request):
    """1 原始資料 → 預覽 (1.0.5): one byte range of a stored raw file, for the page's own preview of PDF, images and
    HTML. The page binds the job to the repository and stages nothing; the bytes come through ``repo.read`` (one range
    per job, so the answer stays inside the worker frame). The page keeps the ranges per SHA-256 and asks for the next
    one with ``offset`` = ``next``. Answer: ``{path, offset, size, base64, next}`` (``next`` is null at the end)."""
    path = request.get("path")
    if not isinstance(path, str) or not path.startswith("raw/") or "\\" in path or any(
            part in ("", ".", "..") for part in path.split("/")):
        return failure("run-invalid", detail="path")
    try:
        offset = max(0, int(request.get("offset") or 0))
    except (TypeError, ValueError):
        return failure("run-invalid", detail="offset")
    try:
        reply = host.call("repo.read", path=path, offset=offset)
    except HostError as error:
        missing = error.code in ("file-not-found", "not-found", "runtime-input")
        return failure("raw-missing" if missing else error.code)
    reply = reply if isinstance(reply, dict) else {}
    data = str(reply.get("base64") or "")
    try:
        length = len(base64.b64decode(data, validate=True))
        size = int(reply.get("size") or 0)
    except (ValueError, TypeError):
        return failure("raw-missing")
    following = offset + length if length and offset + length < size else None
    return {"path": path, "offset": offset, "size": size, "base64": data, "next": following}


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


LIST_PAGE = 300  # rows of raw-list and card-list per job answer


LIST_BYTES = 128 * 1024  # one page as the worker frame counts it (JSON, non-ASCII escaped: a CJK character is 6 bytes)


def _page(rows, request):
    """Rows from ``cursor``: at most LIST_PAGE and LIST_BYTES (1.0.6, review B1: long CJK titles and tags overflowed the
    192 KiB frame at 300 rows), at least one."""
    try:
        start = max(0, int(request.get("cursor") or 0))
    except (TypeError, ValueError):
        start = 0
    shown, budget = [], LIST_BYTES
    for row in rows[start:start + LIST_PAGE]:
        size = len(json.dumps(row, ensure_ascii=True)) + 2
        if shown and size > budget:
            break
        shown.append(row)
        budget -= size
    following = start + len(shown)
    return shown, (str(following) if following < len(rows) else None)


def raw_list_job(job, host, request):
    """① 原始資料: the KB's raw files with their conversion state, whether cards were made from them and 選用.
    Staged: kb.json, selection.json, .index/index.sqlite."""
    kb = kbmeta.load(job.repo / "kb.json")
    processed = set(kb["skillRaw"])
    excluded = selection.load(job.repo).raw_excluded
    try:
        index = Index(job)
    except Refusal as refusal:
        return _refused(refusal)
    try:
        rows = []
        for row in index.db.execute("SELECT r.path, r.sha256, r.bytes, r.text_chars, "
                                    "(SELECT COUNT(DISTINCT card_id) FROM card_raw cr WHERE cr.raw_path = r.path) AS cards "
                                    "FROM raw r ORDER BY r.path"):
            rows.append({"sha256": row["sha256"], "path": row["path"], "name": shown_name(row["path"]),
                         "bytes": row["bytes"], "converted": row["text_chars"] is not None, "chars": row["text_chars"],
                         "processed": row["sha256"] in processed, "cards": row["cards"],
                         "used": row["sha256"] not in excluded})
    finally:
        index.close()
    shown, following = _page(rows, request)
    return {"raw": shown, "total": len(rows), "next": following}


def card_list_job(job, host, request):
    """② 卡片: every card file of the KB (also those left out of the index) with 選用. Staged: cards/, selection.json."""
    excluded = selection.load(job.repo).cards_excluded
    rows = []
    for card_id, entry in sorted(existing_cards(job).items()):
        try:
            header, _, _ = parse_document(entry["data"])
        except Refusal:
            header = {}
        tags = header.get("tags") if isinstance(header.get("tags"), dict) else {}
        rows.append({"id": card_id, "title": entry["title"] or card_id, "origin": entry["origin"],
                     "tags": {name: values for name, values in tags.items() if isinstance(values, list)},
                     "used": card_id not in excluded})
    shown, following = _page(rows, request)
    return {"cards": shown, "total": len(rows), "next": following}


def verify_job(job, host, request):
    """③ 檢查 → 執行此階段: check every card again against the KB's Skill (nothing is changed). Staged: kb.json,
    skill/, cards/, .index/index.sqlite (the raw files the KB holds)."""
    kb = kbmeta.load(job.repo / "kb.json")
    skill = parse_skill((job.repo / "skill" / "SKILL.md").read_bytes(), kb.get("title"))
    known = set()
    try:
        index = Index(job)
        try:
            known = {row[0] for row in index.db.execute("SELECT sha256 FROM raw")}
        finally:
            index.close()
    except Refusal as refusal:
        return _refused(refusal)
    rejected = []
    cards = existing_cards(job)
    for card_id, entry in sorted(cards.items()):
        card, reasons = check_card(entry["data"], card_id + ".md", skill, known)
        if card is None:
            first = reasons[0] if reasons else reason("run-invalid", detail="card")
            rejected.append(dict(name=card_id + ".md", **page_reason(first), reasons=reasons))
    return {"checked": len(cards), "accepted": len(cards) - len(rejected), "rejected": rejected[:200],
            "rejectedTotal": len(rejected)}


def select_job(job, host, request):
    """Save the 選用 checkboxes: ``{raw: {sha256: used}, cards: {id: used}, expectedHead}`` into selection.json with a
    ``Kind: settings`` commit. Staged: selection.json."""
    run = request.get("run") or "s" + uuid.uuid4().hex[:20]
    if not valid_run(run):
        return failure("run-invalid", detail="run")
    current = selection.load(job.repo)
    for sha, used in (request.get("raw") or {}).items():
        if isinstance(sha, str) and selection.SHA256.fullmatch(sha):
            (current.raw_excluded.discard if used else current.raw_excluded.add)(sha)
    for card_id, used in (request.get("cards") or {}).items():
        if valid_id(card_id):
            (current.cards_excluded.discard if used else current.cards_excluded.add)(card_id)
    before = selection.load(job.repo)
    if (before.raw_excluded, before.cards_excluded) == (current.raw_excluded, current.cards_excluded):
        return {"changed": False, "head": request.get("expectedHead")}
    job.clear_out_repo()
    job.write_out(selection.PATH, selection.dump(current))
    text = message("settings", run, "Update the selection of raw files and cards")
    try:
        reply = host.call("repo.apply", message=text, expectedHead=request.get("expectedHead"))
    except HostError as error:
        return failure(error.code)
    return {"changed": True, "head": reply.get("head") if isinstance(reply, dict) else None}
