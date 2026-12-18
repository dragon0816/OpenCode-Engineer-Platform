"""Placement: check produced or imported cards, store them with their raw files, and commit once (design §2.4 step 3,
§3.2, §3.3, §2.3 更換 Skill).

Requests (``op: place``)::

    {run, kind: "import", path: "skill" | "import", head,
     picks: [handle, …],        # path ①: the raw files; path ②: cards plus the raw files they cite
     cards: [handle, …],        # path ①: output handles holding the produced .md card files
     conversions: [handle, …]}  # output handles of convert jobs (text renditions)

    {run, kind: "skill", head, skill: handle, cards: [handle, …], conversions: [handle, …]}

Staged repository paths: kb.json, skill/, cards/, raw/ and .index/index.sqlite (its raw table saves re-hashing).
"""

import re
from datetime import datetime, timezone

from . import index, kbmeta
from .card import check_card
from .commit import message, valid_run
from .db import connect_readonly
from .header import parse_document
from .host import HostError
from .jobdir import walk_files
from .rawname import name_prefix, raw_name, sha256_file
from .reasons import Refusal, reason
from .skill import builtin_bytes, load_skill, parse_skill

KIND_ORIGIN = {"skill": "skill", "import": "import"}


def picked_skill(job, handle):
    """The bytes of the Skill the person picked (the only file, else the one named SKILL.md, else the first .md file);
    the built-in general Skill when nothing was picked."""
    if not handle:
        return builtin_bytes()
    files, _ = walk_files(job.pick(handle))
    if not files:
        return builtin_bytes()
    named = [item for item in files if item[0].lower().endswith("skill.md")]
    markdown = [item for item in files if item[0].lower().endswith(".md")]
    chosen = (named or markdown or files)[0]
    return chosen[1].read_bytes()


def looks_like_card(data):
    """True for a .md file whose header has a top-level ``format:`` line (path ② tells cards from raw files so)."""
    lines = data[:65536].decode("utf-8", "replace").lstrip("﻿").split("\n")
    if not lines or lines[0].rstrip("\r") != "---":
        return False
    for line in lines[1:]:
        line = line.rstrip("\r")
        if line == "---":
            return False
        if line.startswith("format:"):
            return True
    return False


def _raw_cache(job):
    """path -> (bytes, sha256, rendition characters) from the staged index, so unchanged raw files are not hashed
    again and the new index keeps knowing which renditions exist."""
    index = job.repo / ".index" / "index.sqlite"
    cache = {}
    if index.is_file():
        try:
            connection = connect_readonly(index)
            try:
                for row in connection.execute("SELECT path, sha256, bytes, text_chars FROM raw"):
                    cache[row["path"]] = (row["bytes"], row["sha256"], row["text_chars"])
            finally:
                connection.close()
        except Exception:  # a broken or old index only costs hashing time
            cache = {}
    return cache


def raw_inventory(job):
    """sha256 -> {path, bytes, chars} of the raw files in the KB (chars: rendition size known to the old index)."""
    cache = _raw_cache(job)
    files, _ = walk_files(job.repo / "raw")
    inventory = {}
    for relative, path in files:
        repo_path = "raw/" + relative
        size = path.stat().st_size
        cached = cache.get(repo_path)
        hit = cached and cached[0] == size
        sha = cached[1] if hit else sha256_file(path)
        inventory.setdefault(sha, {"path": repo_path, "bytes": size, "chars": cached[2] if hit else None})
    rendition = job.repo / ".index" / "text"
    for sha, item in inventory.items():
        staged = rendition / (sha + ".txt")
        if item["chars"] is None and staged.is_file():
            item["chars"] = len(staged.read_text(encoding="utf-8").rstrip("\n"))
    return inventory


def existing_cards(job):
    """id -> {data, origin, title} of the cards in the KB (title is None when the header has none)."""
    cards = {}
    files, _ = walk_files(job.repo / "cards")
    for relative, path in files:
        if "/" in relative or not relative.endswith(".md"):
            continue
        data = path.read_bytes()
        try:
            header, _, _ = parse_document(data)
            origin = header.get("origin")
            title = header.get("title")
        except Refusal:
            origin = title = None
        cards[relative[:-3]] = {"data": data, "origin": origin if origin in KIND_ORIGIN else "import",
                                "title": title if isinstance(title, str) and title.strip() else None}
    return cards


def _collect(job, card_handles, pick_handles, split_picks):
    """Gather card candidates and run raw files. Returns (candidates, run_raw, skipped)."""
    candidates = []
    run_raw = {}
    skipped = []
    for handle in card_handles:
        files, links = walk_files(job.output(handle))
        skipped += links
        for relative, path in files:
            if relative.lower().endswith(".md"):
                candidates.append({"file": path.name, "source": relative, "data": path.read_bytes()})
    for handle in pick_handles:
        files, links = walk_files(job.pick(handle))
        skipped += links
        for relative, path in files:
            data = None
            if split_picks and relative.lower().endswith(".md"):
                data = path.read_bytes()
                if looks_like_card(data):
                    candidates.append({"file": path.name, "source": relative, "data": data})
                    continue
            sha = sha256_file(path)
            run_raw.setdefault(sha, {"name": path.name, "source": relative, "path": path, "bytes": path.stat().st_size})
    return candidates, run_raw, skipped


def _renditions(job, handles):
    """sha256 -> Path of text renditions from convert outputs (the latest handle wins)."""
    found = {}
    for handle in handles:
        files, _ = walk_files(job.output(handle) / "text")
        for relative, path in files:
            if relative.endswith(".txt") and "/" not in relative:
                found[relative[:-4]] = path
    return found


SHA_IN_PATH = re.compile(r"(?:^|/)([0-9a-f]{64})(?:/|$)")


def source_raw(candidate, known_raw):
    """The raw file (SHA-256) a produced card came from, or None (1.0.6 per-file outcomes): the first raw file its
    header cites that is known, else the raw folder of the Gateway output (``cards/<sha256>/…``)."""
    try:
        header, _, _ = parse_document(candidate["data"])
        for item in header.get("raw") or []:
            if isinstance(item, dict) and item.get("sha256") in known_raw:
                return item["sha256"]
    except Refusal:
        pass
    match = SHA_IN_PATH.search(candidate["source"])
    return match.group(1) if match else None


def _check_all(candidates, skill, known_raw, blocked_ids, rejected, by_raw=None):
    accepted = {}
    for candidate in candidates:
        card, reasons = check_card(candidate["data"], candidate["file"], skill, known_raw)
        if card is not None and card.id in accepted:
            card, reasons = None, [reason("card-id-duplicate", id=card.id)]
        if card is not None and card.id in blocked_ids:
            card, reasons = None, [reason("card-id-imported", id=card.id)]
        sha = source_raw(candidate, known_raw) if by_raw is not None else None
        if card is None:
            rejected.append({"file": candidate["file"], "source": candidate["source"], "reasons": reasons, "sha256": sha})
        else:
            accepted[card.id] = card
        if sha:
            counts = by_raw.setdefault(sha, {"accepted": 0, "rejected": 0})
            counts["accepted" if card is not None else "rejected"] += 1
    return accepted


def place(job, host, request):
    """Run the placing job of a run. Returns the run result (accepted, rejected, removed, raw, commit)."""
    run = request.get("run")
    kind = request.get("kind")
    if not valid_run(run) or kind not in ("import", "skill"):
        raise Refusal("run-invalid", detail="run or kind")
    path = request.get("path", "import") if kind == "import" else "skill"
    if path not in ("skill", "import"):
        raise Refusal("run-invalid", detail="path")
    kb = kbmeta.load(job.repo / "kb.json")
    if kind == "skill":
        skill, skill_bytes = load_skill(picked_skill(job, request.get("skill")), kb.get("title"))
    else:
        skill = parse_skill((job.repo / "skill" / "SKILL.md").read_bytes(), kb.get("title"))

    inventory = raw_inventory(job)
    current = existing_cards(job)
    candidates, run_raw, skipped = _collect(
        job, request.get("cards", []), request.get("picks", []) if kind == "import" else [],
        split_picks=(path == "import"))
    known_raw = set(inventory) | set(run_raw)
    rejected = []
    removed = []

    blocked = set()
    keep_import = {}
    if kind == "skill":
        # Owner C1: imported cards are checked against the new Skill; those that pass stay, the others are removed in
        # the same commit and listed with their reasons.
        for card_id, existing in sorted(current.items()):
            if existing["origin"] != "import":
                continue
            card, reasons = check_card(existing["data"], card_id + ".md", skill, set(inventory))
            if card is None:
                removed.append({"id": card_id, "origin": "import", "title": existing["title"], "reasons": reasons})
            else:
                keep_import[card_id] = existing
                blocked.add(card_id)

    by_raw = {}
    accepted = _check_all(candidates, skill, known_raw, blocked, rejected, by_raw)
    host.progress(30)  # the page's stage row: 檢查 is done when the commit is made; 60+ is 建立索引

    # Raw files: cited by an accepted card and not yet in the KB are stored under a new safe name.
    cited = {item["sha256"] for card in accepted.values() for item in card.raw}
    taken = {}
    for sha, item in inventory.items():
        prefix = name_prefix(item["path"])
        if prefix:
            taken[prefix] = sha
    paths = {sha: item["path"] for sha, item in inventory.items()}
    stored = []
    for sha in sorted(cited - set(inventory), key=lambda value: run_raw[value]["source"]):
        item = run_raw[sha]
        new_path = raw_name(sha, item["name"], taken)
        paths[sha] = new_path
        stored.append({"sha256": sha, "name": item["name"], "path": new_path, "bytes": item["bytes"],
                       "source": item["path"]})
    unused = [{"name": item["name"], "sha256": sha, "reason": reason("raw-unused")}
              for sha, item in sorted(run_raw.items(), key=lambda pair: pair[1]["source"])
              if sha not in cited and sha not in inventory]

    origin = "skill" if path == "skill" else "import"
    written = {}
    for card_id, card in accepted.items():
        written[card_id] = card.render(origin, paths)
    status = {card_id: ("updated" if card_id in current else "new") for card_id in accepted}

    removals = [entry["id"] for entry in removed]
    if kind == "skill":
        for card_id, existing in current.items():
            if existing["origin"] == "skill" and card_id not in written:
                removals.append(card_id)
                removed.append({"id": card_id, "origin": "skill", "title": existing["title"], "reasons": []})

    kb_changed = False
    if path == "skill":
        # The raw files this Skill has worked on (② leaves them out next time). 1.0.6: a Skill change records the
        # files it ran on too, so files that were still waiting when the Skill changed are not run a second time.
        processed = {sha for sha in run_raw if sha in inventory or sha in cited}
        processed |= {sha for sha in request.get("processed") or [] if sha in inventory}
        before = set(kb["skillRaw"])
        kb["skillRaw"] = sorted(before | processed)
        kb_changed = set(kb["skillRaw"]) != before

    result = {
        "run": run, "kind": kind, "path": path,
        "accepted": [{"id": card_id, "title": card.title, "status": status[card_id]}
                     for card_id, card in sorted(accepted.items())],
        "rejected": rejected,
        "removed": sorted(removed, key=lambda entry: entry["id"]),
        "kept": sorted(keep_import),
        "raw": {"stored": [{key: item[key] for key in ("sha256", "name", "path")} for item in stored],
                "unused": unused},
        "skipped": sorted(set(skipped)),  # names of links not followed (plain strings, as in the run summary)
        "byRaw": by_raw,  # sha256 -> {accepted, rejected}: the cards each raw file gave (1.0.6 per-file outcomes)
        "committed": False, "head": request.get("head"),
    }
    if kind == "import" and not accepted:
        return result

    job.clear_out_repo()
    for card_id, text in written.items():
        job.write_out("cards/" + card_id + ".md", text)
    for item in stored:
        job.write_out(item["path"], item["source"].read_bytes())
    renditions = _renditions(job, request.get("conversions", []))
    for item in stored:
        text = renditions.get(item["sha256"])
        if text is not None:
            job.write_out(".index/text/" + item["sha256"] + ".txt", text.read_bytes())
    if kind == "skill":
        job.write_out("skill/SKILL.md", skill_bytes)
    if kb_changed:
        job.write_out("kb.json", kbmeta.dump(kb))
    job.write_removals(["cards/" + card_id + ".md" for card_id in removals])

    if kind == "skill":
        subject = f"Change Skill to {skill.name}"
        sections = [("Removed imported cards", [entry["id"] for entry in removed if entry["origin"] == "import"])]
    else:
        subject = f"Import {len(accepted)} card{'s' if len(accepted) != 1 else ''}"
        sections = [("Raw files", [f"{item['name']} -> {item['path']}" for item in stored])]
    text = message(kind, run, subject, sections)
    try:
        reply = host.call("repo.apply", message=text, expectedHead=request.get("head"))
    except HostError as error:
        result["error"] = error.code
        return result
    result["committed"] = True
    result["head"] = reply.get("head") if isinstance(reply, dict) else None

    final_cards = {card_id: existing["data"] for card_id, existing in current.items() if card_id not in removals}
    final_cards.update({card_id: text.encode("utf-8") for card_id, text in written.items()})
    raw_rows = {sha: {"path": item["path"], "bytes": item["bytes"]} for sha, item in inventory.items()}
    raw_rows.update({item["sha256"]: {"path": item["path"], "bytes": item["bytes"]} for item in stored})
    host.progress(60)
    state = {"cards": final_cards, "raw": raw_rows, "skill": skill, "kb": kb,
             "chars": {sha: item["chars"] for sha, item in inventory.items()},
             "texts": {item["sha256"]: renditions.get(item["sha256"]) for item in stored}}
    result["index"] = index.write(job, host, state, result["head"])
    return result


def store_raw(job, host, request):
    """① 執行此階段 (kind ``store``): add the picked raw files that converted to the KB with their text renditions, so
    ② can make cards from them later. Files already in the KB are left as they are. One ``Kind: import`` commit (so
    撤銷上一次 can take it back), then the index."""
    run = request.get("run")
    if not valid_run(run):
        raise Refusal("run-invalid", detail="run")
    kb = kbmeta.load(job.repo / "kb.json")
    skill = parse_skill((job.repo / "skill" / "SKILL.md").read_bytes(), kb.get("title"))
    inventory = raw_inventory(job)
    _, run_raw, skipped = _collect(job, [], request.get("picks", []), split_picks=False)
    renditions = _renditions(job, request.get("conversions", []))
    taken = {}
    for sha, item in inventory.items():
        prefix = name_prefix(item["path"])
        if prefix:
            taken[prefix] = sha
    stored = []
    for sha in sorted(set(run_raw) - set(inventory), key=lambda value: run_raw[value]["source"]):
        if sha not in renditions:
            continue  # conversion refused it; the run summary lists the reason
        item = run_raw[sha]
        stored.append({"sha256": sha, "name": item["name"], "path": raw_name(sha, item["name"], taken),
                       "bytes": item["bytes"], "source": item["path"]})
    existing = sorted(item["name"] for sha, item in run_raw.items() if sha in inventory)
    result = {"stored": [{key: item[key] for key in ("sha256", "name", "path")} for item in stored],
              "existing": existing, "skipped": sorted(set(skipped)), "committed": False, "head": request.get("head")}
    if not stored:
        return result
    job.clear_out_repo()
    for item in stored:
        job.write_out(item["path"], item["source"].read_bytes())
        job.write_out(".index/text/" + item["sha256"] + ".txt", renditions[item["sha256"]].read_bytes())
    count = len(stored)
    text = message("import", run, f"Add {count} raw file{'s' if count != 1 else ''}",
                   [("Raw files", [f"{item['name']} -> {item['path']}" for item in stored])])
    try:
        reply = host.call("repo.apply", message=text, expectedHead=request.get("head"))
    except HostError as error:
        result["error"] = error.code
        return result
    result["committed"] = True
    result["head"] = reply.get("head") if isinstance(reply, dict) else None
    raw_rows = {sha: {"path": item["path"], "bytes": item["bytes"]} for sha, item in inventory.items()}
    raw_rows.update({item["sha256"]: {"path": item["path"], "bytes": item["bytes"]} for item in stored})
    state = {"cards": {card_id: entry["data"] for card_id, entry in existing_cards(job).items()}, "raw": raw_rows,
             "skill": skill, "kb": kb, "chars": {sha: item["chars"] for sha, item in inventory.items()},
             "texts": {item["sha256"]: renditions[item["sha256"]] for item in stored}}
    result["index"] = index.write(job, host, state, result["head"])
    return result


def init(job, host, request):
    """Write a new KB's first commit: kb.json, .gitignore and the Skill (``Kind: skill``, so no undo)."""
    run = request.get("run")
    if not valid_run(run):
        raise Refusal("run-invalid", detail="run")
    skill, skill_bytes = load_skill(picked_skill(job, request.get("skill")), request.get("title"))
    created = request.get("created") or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    kb = kbmeta.new(request.get("id"), request.get("title"), request.get("about", ""), created)
    job.clear_out_repo()
    job.write_out("kb.json", kbmeta.dump(kb))
    job.write_out(".gitignore", kbmeta.GITIGNORE)
    job.write_out("skill/SKILL.md", skill_bytes)
    text = message("skill", run, f"Create knowledge base with Skill {skill.name}")
    try:
        reply = host.call("repo.apply", message=text, expectedHead=request.get("head"))
    except HostError as error:
        return {"committed": False, "error": error.code}
    head = reply.get("head") if isinstance(reply, dict) else None
    state = {"cards": {}, "raw": {}, "skill": skill, "kb": kb, "texts": {}}
    return {"committed": True, "head": head, "skill": skill.summary(), "exact": skill.exact,
            "index": index.write(job, host, state, head)}
