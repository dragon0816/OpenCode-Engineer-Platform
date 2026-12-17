"""The conversion step of a run, spread over as many jobs as it needs (design §2.4 step 1, §6.3).

Request (``op: convert``)::

    {run, source: "picks" | "repo", picks: [handle, …], previous: handle?, skipCards: bool, head?}

- ``picks``: raw files the user picked; text renditions go to out/files/text/<sha256>.txt (an output handle the
  placing job stages).
- ``repo``: raw files of the KB staged from raw/ (rebuild, clone, pull); renditions missing from the index are made and
  written to .index/text/ with a message-less ``repo.apply``.

Each job carries the earlier jobs' output forward (``previous``), so the latest output handle holds everything. A job
stops at a file boundary, or inside a long scan at an OCR page boundary, when it nears the job's bounds, and says so
with ``done: false``; the page starts the next job with ``previous`` set to this job's output.
"""

import json
import shutil

from .convert import Ocr, convert
from .db import connect_readonly
from .host import HostError
from .jobdir import walk_files
from .place import looks_like_card
from .rawname import sha256_file
from .reasons import Refusal

STATE = "convert.json"


def _load_previous(job, handle):
    if not handle:
        return {}, None
    folder = job.output(handle)
    try:
        state = json.loads((folder / STATE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise Refusal("run-invalid", detail="the previous conversion output") from None
    texts, _ = walk_files(folder / "text")
    for relative, path in texts:
        target = job.out_files / "text" / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(path, target)
    return state.get("entries", {}), state.get("partial")


def _with_renditions(job):
    """SHA-256s whose text rendition the KB already has (from the staged index)."""
    index = job.repo / ".index" / "index.sqlite"
    if not index.is_file():
        return set()
    try:
        connection = connect_readonly(index)
        try:
            return {row["sha256"] for row in connection.execute("SELECT sha256 FROM raw WHERE text_chars IS NOT NULL")}
        finally:
            connection.close()
    except Exception:
        return set()


def _sources(job, request):
    files = []
    skipped = []
    if request.get("source", "picks") == "repo":
        found, links = walk_files(job.repo / "raw")
        files = [(relative, path) for relative, path in found]
        skipped += links
    else:
        skipped += job.skipped_links()
        for handle in request.get("picks", []):
            found, links = walk_files(job.pick(handle))
            skipped += links
            for relative, path in found:
                if request.get("skipCards") and relative.lower().endswith(".md") and looks_like_card(path.read_bytes()):
                    continue
                files.append((relative, path))
    return files, skipped


def run_convert(job, host, request):
    source = request.get("source", "picks")
    if source not in ("picks", "repo"):
        raise Refusal("run-invalid", detail="source")
    entries, partial = _load_previous(job, request.get("previous"))
    existing = _with_renditions(job)
    files, skipped = _sources(job, request)
    ocr = Ocr(host)
    done = True
    files = [(relative, path, sha256_file(path)) for relative, path in files]
    total = len(files)
    for number, (relative, path, sha) in enumerate(files):
        resume = partial["state"] if partial and partial.get("sha") == sha else None
        if sha in entries and resume is None:
            continue
        if sha in existing:
            entries[sha] = {"name": path.name, "status": "existing"}
            continue
        if host.budget.near(calls=2, seconds=10):
            done = False
            break
        try:
            outcome = convert(path.name, path.read_bytes(), ocr, resume)
        except Refusal as refusal:
            entries[sha] = {"name": path.name, "source": relative, "status": "rejected", "reason": refusal.reason}
            partial = None
            continue
        except HostError:
            done = False
            break
        if outcome["status"] == "partial":
            partial = {"sha": sha, "state": outcome["state"]}
            done = False
            break
        partial = None
        text = outcome["text"] + "\n"
        if source == "repo":
            job.write_out(".index/text/" + sha + ".txt", text)
        job.write_file("text/" + sha + ".txt", text)
        entries[sha] = {"name": path.name, "source": relative, "status": "done", "chars": len(outcome["text"]),
                        "ocrPages": outcome["ocrPages"], "warnings": outcome["warnings"]}
        host.progress(100 * (number + 1) // max(1, total))
    job.write_file(STATE, json.dumps({"format": "oep.knowledge.convert/1", "entries": entries,
                                      "partial": partial}, ensure_ascii=False))
    applied = None
    if source == "repo" and job.out_repo.exists():
        try:
            applied = host.call("repo.apply", expectedHead=request.get("head"))
        except HostError as error:
            return {"done": False, "error": error.code}
    remaining = sum(1 for _, _, sha in files if sha not in entries) + (1 if partial else 0)
    return {
        "done": done and not partial,
        "converted": [dict(sha256=sha, **{k: v for k, v in entry.items() if k != "status"})
                      for sha, entry in entries.items() if entry["status"] == "done"],
        "rejected": [{"sha256": sha, "name": entry["name"], "reason": entry["reason"]}
                     for sha, entry in entries.items() if entry["status"] == "rejected"],
        "existing": sorted(sha for sha, entry in entries.items() if entry["status"] == "existing"),
        "remaining": remaining,
        "ocrPagesThisJob": ocr.used,
        "skipped": sorted(set(skipped)),  # names of links not followed (plain strings, as in the run summary)
        "head": applied.get("head") if isinstance(applied, dict) else request.get("head"),
    }
