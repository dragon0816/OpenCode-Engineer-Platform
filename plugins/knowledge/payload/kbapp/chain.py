"""A run as a chain the worker drives (page contract, KNOWLEDGE_PIPELINE_PAGE.md §3).

The page starts ``{op: 'run', kind, processor, expectedHead}`` and follows each result: ``{next: {input, stage?,
picks?, helpers?}}`` starts another job (after the helper tasks), ``{summary}`` ends the run. The page knows no steps;
this module does:

| kind | jobs |
| --- | --- |
| ``create`` | init (first commit) |
| ``raw`` (path ①) | convert … → generate … (Gateway) or prepare + helper tasks → place |
| ``cards`` (path ②) | convert … (raw files among the picks) → place |
| ``skill`` (更換 Skill) | generate … or prepare + helper tasks (on the renditions of ``skillRaw``) → place |
| ``store`` (① 執行此階段) | convert … → place_raw (the raw files and their renditions, no cards) |
| ``generate`` (② 執行此階段) | generate … or prepare + helper tasks on the KB's raw files that have no cards yet and
  are not left out (選用) → place |

The worker does not learn handle names from the page; it sees the staged folders. Every chain job marks its output
with ``step.json`` ``{run, step, seq}``, so a later job finds the latest conversion or generation output among all the
staged outputs; outputs without a mark are helper outputs (cards). A failure is answered as ``{error, params, reason}``
(the page treats it as the job's error code).
"""

import json
import uuid

from .commit import valid_run
from .convertjob import STATE as CONVERT_STATE, run_convert
from .kbmeta import load as load_kb
from .place import init, place, store_raw
from .rawname import shown_name
from .reasons import Refusal, reason
from .runner import STATE as GENERATE_STATE, index_names, prepare_helper, raw_list, run_generate

MARK = "step.json"
PLACE_STAGE = ["kb.json", "skill/", "cards/", "raw/", ".index/", "selection.json"]
GENERATE_STAGE = ["kb.json", "skill/", "selection.json", ".index/"]
KINDS = ("create", "raw", "cards", "skill", "store", "generate")
PROCESSORS = ("gateway", "claude-code", "codex")

# Our reason codes -> the codes the page words itself (§3 run summary); other codes keep their worker reason.
PAGE_CODES = {
    "raw-image-format": "image-format",
    "raw-no-text": "no-text",
    "raw-unsupported": "format-unsupported",
    "card-raw-missing": "raw-missing",
    "card-tag-required": "tag-required",
    "card-tag-closed": "tag-value",
    "card-section-missing": "section-missing",
    "raw-paragraph": "paragraph-too-long",
    "card-skill-failed": "skill-mismatch",
}


def page_reason(item):
    """``{code, params, reason}`` for the page from one of our reason dicts."""
    code = item["code"]
    params = dict(item.get("params") or {})
    if code.startswith("header-") and "line" in params:
        page_code = "header-invalid"
    else:
        page_code = PAGE_CODES.get(code, code)
    if code == "card-raw-missing":
        params = {"sha256": params.get("sha256", "")}
    elif code == "card-section-missing":
        params = {"section": params.get("name", "")}
    elif code == "raw-no-text":
        warnings = [value for value in params.get("ocr", "").split(",") if value]
        params = {"warning": warnings[0]} if warnings else {}
    elif page_code == "header-invalid":
        params = {"line": int(params["line"])} if str(params["line"]).isdigit() else params
    return {"code": page_code, "params": params, "reason": item}


def _place_raw(job, host, request, run, head, marked):
    """① 執行此階段: store the converted raw files (and their renditions) without making cards."""
    result = store_raw(job, host, {"run": run, "head": head, "picks": job.staged("picks"),
                                   "conversions": marked.get("convert", [])})
    if result.get("error"):
        return failure(result["error"])
    rejected = []
    ocr = 0
    latest_convert = _latest(marked, "convert")
    if latest_convert:
        state = json.loads((job.output(latest_convert) / CONVERT_STATE).read_text(encoding="utf-8"))
        entries = list(state.get("entries", {}).values())
        rejected = [dict(name=entry["name"], **page_reason(entry["reason"]))
                    for entry in entries if entry.get("status") == "rejected"]
        # Scanned files read with OCR, so the page can say so (1.0.1 always answered 0 here).
        ocr = sum(1 for entry in entries if entry.get("status") != "rejected" and entry.get("ocrPages"))
    return {"summary": {"kind": "store", "commit": result["head"] if result["committed"] else None,
                        "accepted": 0, "updated": 0, "stored": result["stored"], "existing": result["existing"],
                        "rejected": rejected, "removed": [], "ocr": ocr, "index": result.get("index"),
                        "skipped": sorted(set(job.skipped_links()))}}


def failure(code, params=None, detail=None):
    item = reason("run-invalid", detail=detail) if detail else None
    return {"error": code, "params": params or {}, "reason": item}


def _mark(job, run, step, seq):
    job.write_file(MARK, json.dumps({"run": run, "step": step, "seq": seq}))


def _marked(job, run):
    """step -> [handles] of this run's staged outputs, oldest first; plus the unmarked (helper) outputs."""
    steps = {}
    helpers = []
    for handle in job.staged("outputs"):
        try:
            mark = json.loads((job.output(handle) / MARK).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            helpers.append(handle)
            continue
        if isinstance(mark, dict) and mark.get("run") == run:
            steps.setdefault(mark.get("step"), []).append((mark.get("seq", 0), handle))
    return {step: [handle for _, handle in sorted(items)] for step, items in steps.items()}, helpers


def _latest(marked, step):
    handles = marked.get(step) or []
    return handles[-1] if handles else None


def _next(base, step, seq, stage=None, picks=True, helpers=None, helper_prompt=None, counts=None):
    data = {"input": dict(base, step=step, seq=seq + 1), "picks": picks}
    if counts is not None:
        # What the finished stage did, for the page's stage row (轉檔 3/4 …); the page only shows it.
        data["counts"] = counts
    if stage is not None:
        data["stage"] = stage
    if helpers is not None:
        data["helpers"] = helpers
    if helper_prompt is not None:
        # One prompt for every task (a task's own ``prompt`` would win): repeating it per task made the result of a
        # run with many files larger than the worker frame.
        data["helperPrompt"] = helper_prompt
    return {"next": data}


def _skill_pick(job):
    """The staged Skill pick, or None (the create run then uses the built-in general Skill)."""
    picks = job.staged("picks")
    return picks[0] if picks else None


def run_step(job, host, request):
    kind = request.get("kind")
    processor = request.get("processor") or "gateway"
    if kind not in KINDS or processor not in PROCESSORS:
        return failure("run-invalid", detail="kind or processor")
    run = request.get("run") or "r" + uuid.uuid4().hex[:20]
    if not valid_run(run):
        return failure("run-invalid", detail="run")
    step = request.get("step") or "start"
    seq = int(request.get("seq") or 0)
    head = request.get("expectedHead")
    base = {"op": "run", "kind": kind, "processor": processor, "expectedHead": head, "run": run}
    if request.get("raw") is not None:
        # The raw SHA-256s name folders of this job's output (cards/<sha>/…, parts/<sha>/…): only exact hashes.
        if raw_list(request["raw"]) is None:
            return failure("run-invalid", detail="raw")
        if kind in ("skill", "generate") and request["raw"]:
            base["raw"] = request["raw"]  # carried to every later step (② marks them processed at place)
    if kind == "create":
        return _create(job, host, request, run, head)
    marked, helper_outputs = _marked(job, run)
    if step == "start" and kind in ("raw", "cards", "store"):
        step = "convert"
    _mark(job, run, step, seq)

    if step == "convert":
        converted = run_convert(job, host, {"run": run, "source": "picks", "picks": job.staged("picks"),
                                            "previous": _latest(marked, "convert"), "skipCards": kind == "cards"})
        if "error" in converted:
            return failure(converted["error"])
        counts = {"files": len(converted["converted"]) + len(converted["rejected"]) + len(converted["existing"]),
                  "converted": len(converted["converted"]) + len(converted["existing"]),
                  "rejected": len(converted["rejected"])}
        if not converted["done"]:
            return _next(base, "convert", seq, counts=dict(counts, remaining=converted["remaining"]))
        if kind in ("cards", "store"):
            return _next(base, "place", seq, stage=PLACE_STAGE, counts=counts)
        if processor == "gateway":
            return _next(base, "generate", seq, stage=["kb.json", "skill/"], picks=False, counts=counts)
        return _next(base, "prepare", seq, stage=["kb.json", "skill/"], picks=False, counts=counts)

    skill_handle = _skill_pick(job) if kind == "skill" else None
    if step == "start" and kind == "generate":
        raw = pending_raw(job)
        if not raw:
            return {"summary": {"kind": "generate", "commit": None, "accepted": 0, "updated": 0, "ocr": 0,
                                "rejected": [], "removed": [], "pending": 0}}
        base["raw"] = raw
        return _next(base, "generate" if processor == "gateway" else "prepare", seq, stage=GENERATE_STAGE, picks=False,
                     counts={"files": len(raw)})
    if step == "start" and kind == "skill":
        raw = list(load_kb(job.repo / "kb.json")["skillRaw"])
        # 1.0.6: also the raw files still waiting for cards, so a Skill change after a run that made no card at all
        # (the Skill did not fit the data) works on them.
        try:
            raw += [sha for sha in pending_raw(job) if sha not in raw]
        except Refusal:
            pass  # no index yet: only the files the Skill has worked on
        base["raw"] = raw
        stage = ["kb.json", "skill/", ".index/"]
        return _next(base, "generate" if processor == "gateway" else "prepare", seq, stage=stage)

    # change: a Skill change uses the picked Skill, or the built-in general Skill when nothing was picked (1.0.6
    # 「改用內建通用 Skill 重新擷取」), never the KB's current one.
    runner_request = {"run": run, "conversions": marked.get("convert", []), "skill": skill_handle,
                      "change": kind == "skill"}
    if kind in ("skill", "generate"):
        runner_request["raw"] = request.get("raw") or []
    if step == "generate":
        generated = run_generate(job, host, dict(runner_request, previous=_latest(marked, "generate")))
        stage = (["kb.json", "skill/", ".index/"] if kind == "skill" else GENERATE_STAGE if kind == "generate"
                 else ["kb.json", "skill/"])
        counts = {"files": generated["processed"] + generated["remaining"] + len(generated["rejected"]),
                  "processed": generated["processed"], "cards": generated["cards"]}
        if not generated["done"]:
            return _next(base, "generate", seq, stage=stage, picks=kind == "skill", counts=counts)
        return _next(base, "place", seq, stage=PLACE_STAGE, counts=counts)
    if step == "prepare":
        prepared = prepare_helper(job, host, runner_request)
        tasks = [{"label": f"{item['name']} ({item['part']}/{item['of']})" if item["of"] > 1 else item["name"],
                  "inputs": [{"output": "$self", "path": prepared["skill"]}, {"output": "$self", "path": item["input"]}]}
                 for item in prepared["runs"]]
        job.write_file("prepare.json", json.dumps({"missing": prepared["missing"]}, ensure_ascii=False))
        return _next(base, "place", seq, stage=PLACE_STAGE, helpers=tasks, helper_prompt=prepared["prompt"])
    if step == "place":
        return _place(job, host, request, kind, run, head, marked, helper_outputs, skill_handle)
    return failure("run-invalid", detail="step")


def _create(job, host, request, run, head):
    try:
        result = init(job, host, {"run": run, "skill": _skill_pick(job), "id": request.get("id"),
                                  "title": request.get("title"), "about": request.get("about", ""), "head": head})
    except Refusal as refusal:
        return dict(failure(refusal.reason["code"]), reason=refusal.reason)
    if not result.get("committed"):
        return failure(result.get("error") or "commit-failed")
    skill = result["skill"]
    return {"summary": {"kind": "create", "commit": result["head"], "accepted": 0, "updated": 0, "ocr": 0,
                        "rejected": [], "removed": [], "index": result.get("index"),
                        "skill": {"name": skill["name"], "tags": skill["counts"]["tags"],
                                  "builtin": skill["builtin"], "adjusted": not result.get("exact", True)}}}


def pending_raw(job):
    """The KB's raw files ② 產生卡片 works on: in the index, not yet processed (kb.json skillRaw) and not left out."""
    from .db import connect_readonly
    from .selection import load as load_selection
    done = set(load_kb(job.repo / "kb.json")["skillRaw"]) | load_selection(job.repo).raw_excluded
    path = job.repo / ".index" / "index.sqlite"
    if not path.is_file():
        raise Refusal("index-unavailable", detail="build the index first")
    connection = connect_readonly(path)
    try:
        rows = connection.execute("SELECT sha256 FROM raw WHERE text_chars IS NOT NULL ORDER BY path").fetchall()
    finally:
        connection.close()
    return [row[0] for row in rows if row[0] not in done]


def _place(job, host, request, kind, run, head, marked, helper_outputs, skill_handle):
    if kind == "store":
        return _place_raw(job, host, request, run, head, marked)
    cards = list(helper_outputs)
    generated = _latest(marked, "generate")
    if generated:
        cards.append(generated)
    conversions = marked.get("convert", [])
    place_request = {"run": run, "head": head, "cards": cards, "conversions": conversions}
    if kind == "skill":
        place_request.update(kind="skill", skill=skill_handle, processed=request.get("raw") or [])
    elif kind == "generate":
        place_request.update(kind="import", path="skill", picks=[], processed=request.get("raw") or [])
    else:
        place_request.update(kind="import", path="skill" if kind == "raw" else "import", picks=job.staged("picks"))
    result = place(job, host, place_request)
    if result.get("error"):
        return failure(result["error"])

    rejected = []
    ocr = 0
    # Names of the raw files as people gave them: from the index for files already in the KB, from the conversion of
    # this run for new ones (1.0.5 showed a generate run's refused files by their SHA-256).
    names = {sha: shown_name(path) for sha, path in index_names(job).items()}
    converted = []
    latest_convert = _latest(marked, "convert")
    if latest_convert:
        state = json.loads((job.output(latest_convert) / CONVERT_STATE).read_text(encoding="utf-8"))
        for sha, entry in state.get("entries", {}).items():
            names[sha] = entry.get("name", sha)
            if entry.get("status") == "rejected":
                rejected.append(dict(name=entry["name"], **page_reason(entry["reason"])))
            else:
                converted.append(sha)
                if entry.get("ocrPages"):
                    ocr += 1
    failed = {}  # sha256 -> reason: raw files the model or helper could not work on
    for handle in marked.get("generate", [])[-1:]:
        try:
            state = json.loads((job.output(handle) / GENERATE_STATE).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            state = {}
        for sha, item in (state.get("rejected") or {}).items():
            failed[sha] = item
            rejected.append(dict(name=names.get(sha, sha), **page_reason(item)))
    for handle in marked.get("prepare", [])[-1:]:
        try:
            missing = json.loads((job.output(handle) / "prepare.json").read_text(encoding="utf-8"))["missing"]
        except (OSError, ValueError, KeyError):
            missing = []
        for item in missing:
            failed[item["sha256"]] = item["reason"]
        rejected += [dict(name=names.get(item["sha256"], item["sha256"]), **page_reason(item["reason"])) for item in missing]
    refused = {}  # sha256 -> the first reason one of its cards was refused for
    for entry in result["rejected"]:
        first = entry["reasons"][0] if entry["reasons"] else reason("run-invalid", detail="card")
        rejected.append(dict(name=entry["file"], **page_reason(first), reasons=entry["reasons"]))
        if entry.get("sha256"):
            refused.setdefault(entry["sha256"], first)
    removed = []
    # The page lists imported cards the new Skill no longer accepts (owner C1). Cards the Skill made are replaced by
    # this run's cards; they are removed in the commit but are not "removed imports".
    for entry in result["removed"]:
        if entry.get("origin") != "import":
            continue
        first = entry["reasons"][0] if entry["reasons"] else reason("card-skill-failed", detail="")
        removed.append(dict(id=entry["id"], title=entry.get("title") or entry["id"], **page_reason(first)))
    summary = {
        "kind": kind, "commit": result["head"] if result["committed"] else None,
        "accepted": sum(1 for item in result["accepted"] if item["status"] == "new"),
        "updated": sum(1 for item in result["accepted"] if item["status"] == "updated"),
        "ocr": ocr, "rejected": rejected, "removed": removed,
        "stored": result["raw"]["stored"], "unused": result["raw"]["unused"], "index": result.get("index"),
        # Links and junctions not followed: those core skipped in picked folders (input/staging.json, design §6.2)
        # and those the worker skipped in staged outputs. One shape everywhere: the names.
        "skipped": sorted(set(job.skipped_links()) | set(result.get("skipped") or [])),
    }
    if kind != "cards":
        # 1.0.6: what each raw file the model or helper worked on gave: cards, nothing (empty) or only refusals.
        worked = [sha for sha in (request.get("raw") or converted)]
        summary["files"] = file_outcomes(worked, names, result.get("byRaw") or {}, failed, refused)
    return {"summary": summary}


def file_outcomes(order, names, by_raw, failed, refused):
    """[{sha256, name, outcome, cards, refused, reason?}] per raw file, in run order. ``outcome`` is ``cards`` (at
    least one card accepted), ``rejected`` (the model or helper failed on the file, or every card it gave was refused;
    ``reason`` says why) or ``empty`` (no card at all: the AI found nothing the Skill asks for)."""
    files = []
    for sha in dict.fromkeys(order):
        counts = by_raw.get(sha) or {}
        accepted, refusals = int(counts.get("accepted", 0)), int(counts.get("rejected", 0))
        item = {"sha256": sha, "name": names.get(sha, sha), "cards": accepted, "refused": refusals}
        if sha in failed:
            item.update(outcome="rejected", **{"reason": page_reason(failed[sha])})
        elif accepted:
            item["outcome"] = "cards"
        elif refusals:
            item.update(outcome="rejected", reason=page_reason(refused[sha]) if sha in refused else None)
        else:
            item["outcome"] = "empty"
        files.append(item)
    return files
