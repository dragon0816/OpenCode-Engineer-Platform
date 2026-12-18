"""The worker's operations. Each job runs one: the page starts it with ``jobs.start`` and an ``op``; tool jobs come
from core with ``{tool, args, kb, head}``.

| op | what it does |
| --- | --- |
| ``skill-check`` | what a KB would use from a picked SKILL.md (never refused; kept for older pages) |
| ``init`` | first commit of a new KB: kb.json, .gitignore, the Skill |
| ``convert`` | text renditions of picked raw files (resumable) |
| ``generate`` | run the Skill on the Gateway model (resumable) |
| ``helper-prepare`` | prompt, Skill and rendition parts for helper runs |
| ``place`` | check, place and commit a run; build the index |
| ``rebuild`` | missing renditions and a new index (rebuild, clone, pull) |
| ``index-status`` | whether the index reflects HEAD |
| ``raw-bytes`` | one byte range of a raw file for the page's preview (1.0.5) |
| ``db-tables``, ``db-schema``, ``db-rows``, ``db-query`` | ④ 資料庫內容: the index's tables and rows, read-only (kbapp/dbview.py) |
| ``questions``, ``questions-save``, ``questions-import``, ``ask`` | stage 5 測試: the question set and one benchmark
  question (kbapp/bench.py) |
"""

import json

from . import bench, dbview, index
from .chain import page_reason, run_step
from .convertjob import run_convert
from .db import connect_readonly
from .host import Host
from .jobdir import Job, walk_files
from .pageops import (browse_job, card_job, card_list_job, index_job, raw_bytes_job, raw_list_job, raw_text_job, select_job,
                      settings_job, summary_job, verify_job)
from .place import existing_cards, init, picked_skill, place, raw_inventory
from .reasons import Refusal, reason
from .runner import prepare_helper, run_generate
from .skill import check_skill, parse_skill
from .tools import PAGE_BYTES, answer
from . import kbmeta

RESULT_BYTES = 192 * 1024  # a result above this goes to out/files/result.json; the frame carries a short form


def _skill_check(job, host, request):
    """``{ok: true, name, tags, sections, skill}``: what a KB would use from the picked file. A Skill is never refused
    (owner, 2026-12-18); the 1.0.1 page no longer runs this job, it stays for older pages and tests."""
    handle = request.get("skill")
    if not handle:
        staged = job.staged("picks")
        handle = staged[0] if staged else ""
    skill = check_skill(picked_skill(job, handle), request.get("title"))["skill"]
    return {"ok": True, "name": skill["name"], "tags": skill["counts"]["tags"],
            "sections": skill["counts"]["sections"], "skill": skill}


def _rebuild(job, host, request):
    converted = run_convert(job, host, dict(request, source="repo"))
    if "error" in converted or not converted["done"]:
        return dict(converted, index=None)
    head = converted["head"]
    inventory = raw_inventory(job)
    chars = {sha: item["chars"] for sha, item in inventory.items()}
    for item in converted["converted"]:
        chars[item["sha256"]] = item["chars"]
    kb = kbmeta.load(job.repo / "kb.json")
    state = {"cards": {card_id: entry["data"] for card_id, entry in existing_cards(job).items()},
             "raw": {sha: {"path": item["path"], "bytes": item["bytes"]} for sha, item in inventory.items()},
             "skill": parse_skill((job.repo / "skill" / "SKILL.md").read_bytes(), kb.get("title")),
             "kb": kb, "chars": chars, "texts": {}}
    return dict(converted, index=index.write(job, host, state, head))


def _index_status(job, host, request):
    """Staleness from the staged index (``meta.built_from``), else from a staged summary.json."""
    head = request.get("head")
    built_from = cards = None
    path = job.repo / ".index" / "index.sqlite"
    if path.is_file():
        try:
            connection = connect_readonly(path)
            try:
                built_from = dict(connection.execute("SELECT key, value FROM meta").fetchall()).get("built_from")
                cards = connection.execute("SELECT COUNT(*) FROM cards").fetchone()[0]
            finally:
                connection.close()
        except Exception:  # an unreadable index is treated as missing; the page rebuilds it
            built_from = None
    if built_from is None:
        try:
            summary = json.loads((job.repo / ".index" / "summary.json").read_text(encoding="utf-8"))
            built_from, cards = summary.get("built_from"), summary.get("cards", 0)
        except (OSError, ValueError, AttributeError):
            return {"built": False, "stale": True, "head": head}
    return {"built": True, "builtFrom": built_from, "head": head, "stale": built_from != head, "cards": cards}


OPERATIONS = {
    "skill-check": _skill_check,
    "init": init,
    "convert": run_convert,
    "generate": run_generate,
    "helper-prepare": prepare_helper,
    "place": place,
    "rebuild": _rebuild,
    "index-status": _index_status,
    # The page's jobs (KNOWLEDGE_PIPELINE_PAGE.md §3).
    "run": run_step,
    "index": lambda job, host, request: index_job(job, host, request, _rebuild),
    "summary": summary_job,
    "browse": browse_job,
    "card": card_job,
    "raw-text": raw_text_job,
    "raw-bytes": raw_bytes_job,
    # ④ 資料庫內容 (1.0.5).
    "db-tables": dbview.tables_job,
    "db-schema": dbview.schema_job,
    "db-rows": dbview.rows_job,
    "db-query": dbview.query_job,
    "settings": settings_job,
    "raw-list": raw_list_job,
    "card-list": card_list_job,
    "verify": verify_job,
    "select": select_job,
    # Stage 5 測試 (1.0.3).
    "questions": bench.questions_job,
    "questions-save": bench.save_job,
    "questions-import": bench.import_job,
    "ask": bench.ask_job,
}


PAGE_OPS = ("run", "index", "summary", "browse", "card", "raw-text", "raw-bytes", "db-tables", "db-schema", "db-rows", "db-query",
            "settings", "raw-list", "card-list", "verify", "select", "questions", "questions-save", "questions-import",
            "ask")


TRIMMED = ("rejected", "removed", "skipped")  # summary lists the page shows a part of, with <key>Total


def _trim_summary(summary, budget):
    """The summary with its long lists cut to ``budget`` bytes in all; ``<key>Total`` keeps each full count."""
    trimmed = dict(summary)
    lists = [key for key in TRIMMED if isinstance(summary.get(key), list)]
    for key in lists:
        trimmed[key + "Total"] = summary.get(key + "Total", len(summary[key]))
        trimmed[key] = []
    budget -= len(json.dumps(trimmed, ensure_ascii=True))
    for key in lists:  # rejected first: the page lists those first
        for item in summary[key]:
            size = len(json.dumps(item, ensure_ascii=True)) + 2
            if size > budget:
                break
            trimmed[key].append(item)
            budget -= size
    return trimmed


def _fit(job, result):
    """Keep a result within the worker frame: a large one is written to out/files/result.json in full.

    A page result keeps its ``summary`` or ``next`` (the page follows them; without them a run that already committed
    would look failed): only the summary's long lists are cut, with their totals. Other results keep their plain
    values and the length of each list or map."""
    encoded = json.dumps(result, ensure_ascii=True)
    if len(encoded) <= RESULT_BYTES:
        return result
    job.write_file("result.json", json.dumps(result, ensure_ascii=False))
    if "summary" in result or "next" in result:
        short = dict(result, details="result.json")
        if isinstance(result.get("summary"), dict):
            rest = len(json.dumps(dict(short, summary={}), ensure_ascii=True))
            short["summary"] = _trim_summary(result["summary"], RESULT_BYTES - rest - 1024)
        return short
    short = {key: value for key, value in result.items() if not isinstance(value, (list, dict))}
    for key, value in result.items():
        if isinstance(value, (list, dict)):
            short[key + "Count"] = len(value)
    short["details"] = "result.json"
    return short


def handle(request, job=None, host=None):
    """Run one job. ``job`` and ``host`` default to the real job folder and broker."""
    job = job or Job()
    host = host or Host()
    if not isinstance(request, dict):
        return {"ok": False, "reason": reason("run-invalid", detail="input")}
    if "tool" in request:
        result = answer(job, host, request)
        encoded = json.dumps(result, ensure_ascii=True)
        if len(encoded) > PAGE_BYTES + 4096:  # paging keeps answers small; this only guards a programming error
            return {"error": "index-unavailable", "message": "The answer was too large."}
        return result
    operation = OPERATIONS.get(request.get("op"))
    if operation is None:
        return {"ok": False, "reason": reason("run-invalid", detail="op")}
    try:
        result = operation(job, host, request)
    except Refusal as refusal:
        if request.get("op") in PAGE_OPS:
            mapped = page_reason(refusal.reason)
            return {"error": mapped["code"], "params": mapped["params"], "reason": refusal.reason}
        return {"ok": False, "reason": refusal.reason}
    result = dict(result)
    if request.get("op") not in PAGE_OPS:
        result.setdefault("ok", "error" not in result)
    return _fit(job, result)
