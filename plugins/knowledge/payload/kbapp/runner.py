"""Running the KB's Skill over text renditions (design §2.4 step 2).

- **Gateway model** (``op: generate``): the worker calls ``models.generate { system, user }`` per chunk of text and
  writes the card files. On ``context-too-long`` or ``finish: length`` it halves the chunk at a paragraph boundary and
  tries both halves. A chunk is never split below one paragraph: a single paragraph that is still too long rejects
  that raw file with the reason. The text bounds the retries, so no chunk or depth limit is added.
- **Helper** (``op: helper-prepare``): the page runs Claude Code or Codex with ``helpers.run`` once per raw file, with
  staged inputs only. This job writes the prompt and the rendition parts (consecutive parts when a rendition is larger
  than the helper input limit, each its own helper run) to out/files/ for the page to hand over.

Both write cards that the placing job then checks like any imported card.
"""

import json
import re
import shutil
import time
from pathlib import Path

from .card import reserved_name, valid_id
from .db import connect_readonly
from .host import HostError
from .jobdir import walk_files
from .reasons import Refusal, reason
from .skill import load_skill, parse_skill

PROMPTS = Path(__file__).resolve().parent.parent / "prompts"
CARD_MARK = "<<<CARD>>>"
GATEWAY_OUTPUT = (f"\n\n# Output\n\nWrite every card as a complete file. Put a line `{CARD_MARK}` on its own before "
                  "each card. Write nothing else.\n")
HELPER_OUTPUT = ("\n\n# Output\n\nWrite each card as its own file `<id>.md` in your output folder. Write no other "
                 "files.\n")
STATE = "generate.json"
HELPER_PART_BYTES = 32 * 1024 * 1024  # below core's helper input limit (maxExternalInput, 40 MiB) with room for the Skill
BOUNDARY = re.compile(r"\n[ \t]*\n+")
ID_LINE = re.compile(r'^id:[ ]*"?([^"\n#]+?)"?[ ]*(?:#.*)?$', re.M)


HELPER_INPUTS = ("\n\n# Inputs\n\nThe data-processing Skill is the input file `SKILL.md`. The text of the raw file is "
                 "the other input file; its first lines give the raw file's SHA-256 and original name.\n")


def system_prompt(skill_text, output):
    """The runner prompt, the card format and the output rule, then the Skill (or, for a helper, where to find it)."""
    runner = (PROMPTS / "runner.md").read_text(encoding="utf-8")
    card_format = (PROMPTS / "card-format.md").read_text(encoding="utf-8")
    base = runner + "\n\n" + card_format + output
    return base + HELPER_INPUTS if skill_text is None else base + "\n\n# Skill\n\n" + skill_text


def halve(text, start, end):
    """The paragraph boundary nearest the middle of text[start:end], or None for a single paragraph."""
    middle = (end - start) / 2
    best = None
    for match in BOUNDARY.finditer(text, start, end):
        point = match.end() - start
        if 0 < point < end - start and (best is None or abs(point - middle) < abs(best - middle)):
            best = point
    return None if best is None else start + best


def parse_cards(content):
    """Split a model answer into (file name, text) pairs at the card marker lines."""
    pieces = re.split(r"^[ \t]*" + re.escape(CARD_MARK) + r"[ \t]*$", content.replace("\r\n", "\n"), flags=re.M)
    cards = []
    for number, piece in enumerate(pieces[1:], 1):
        text = piece.strip("\n")
        fence = re.fullmatch(r"```(?:markdown|md)?\n(.*)\n```", text, re.S)
        if fence:
            text = fence.group(1)
        if not text.strip():
            continue
        match = ID_LINE.search(text.split("\n---", 1)[0])
        card_id = match.group(1).strip() if match else ""
        # A reserved id (con, nul …) cannot be a file name; the fallback name makes place refuse it as card-id-reserved.
        usable = valid_id(card_id) and not reserved_name(card_id)
        cards.append(((card_id if usable else f"card-{number}") + ".md", text + "\n"))
    return cards


def _renditions(job, handles):
    found = {}
    texts, _ = walk_files(job.repo / ".index" / "text")
    for relative, path in texts:
        found[relative[:-4]] = path
    for handle in handles:
        texts, _ = walk_files(job.output(handle) / "text")
        for relative, path in texts:
            if relative.endswith(".txt") and "/" not in relative:
                found[relative[:-4]] = path
    return found


def index_names(job):
    """sha256 -> repository path of the raw files in the staged index (empty without a usable index)."""
    paths = {}
    index = job.repo / ".index" / "index.sqlite"
    if index.is_file():
        try:
            connection = connect_readonly(index)
            try:
                for row in connection.execute("SELECT sha256, path FROM raw"):
                    paths[row["sha256"]] = row["path"]
            finally:
                connection.close()
        except Exception:
            pass
    return paths


def _names(job, handles):
    names = {sha: path.rsplit("/", 1)[-1] for sha, path in index_names(job).items()}
    for handle in handles:
        try:
            state = json.loads((job.output(handle) / "convert.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        for sha, entry in state.get("entries", {}).items():
            names[sha] = entry.get("name", sha)
    return names


SHA256 = re.compile(r"[0-9a-f]{64}")


def raw_list(value):
    """``value`` as a list of raw-file SHA-256s, or None when it is not one (the hashes become output folder names)."""
    if not isinstance(value, list) or not all(isinstance(item, str) and SHA256.fullmatch(item) for item in value):
        return None
    return list(value)


def _order(job, request, handles):
    if request.get("raw"):
        listed = raw_list(request["raw"])
        if listed is None:
            raise Refusal("run-invalid", detail="raw")
        return listed
    order = []
    for handle in handles:
        try:
            state = json.loads((job.output(handle) / "convert.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        order += [sha for sha, entry in state.get("entries", {}).items()
                  if entry.get("status") in ("done", "existing") and sha not in order]
    return order


def _kb_title(job):
    try:
        return json.loads((job.repo / "kb.json").read_text(encoding="utf-8")).get("title")
    except (OSError, ValueError, AttributeError):
        return None


def _skill(job, request):
    """(Skill, the SKILL.md text the model or helper reads): a picked Skill (更換 Skill) as it will be stored, else the
    KB's own. Neither is ever refused."""
    from .place import picked_skill  # place imports this module's neighbours; a late import avoids a cycle
    if request.get("skill") or request.get("change"):
        # A Skill change: the picked Skill, or the built-in general Skill when nothing was picked (1.0.6).
        skill, data = load_skill(picked_skill(job, request.get("skill")), _kb_title(job))
    else:
        data = (job.repo / "skill" / "SKILL.md").read_bytes()
        skill = parse_skill(data, _kb_title(job))
        if not skill.exact:
            skill, data = load_skill(data, _kb_title(job))
    return skill, data


def _skill_note(skill):
    """A plain reminder of what a Skill without tags, relations or sections allows, so a model does not copy the
    example's tags from the card format."""
    missing = []
    if not skill.tags:
        missing.append("This Skill declares no tags: leave `tags` out of every card.")
    if not skill.relations:
        missing.append("This Skill declares no relation types: leave `relations` out of every card.")
    if not skill.sections:
        missing.append("This Skill declares no extra sections: write only `## Summary` and `## Evidence`.")
    return ("\n\n# Note\n\n" + "\n".join("- " + line for line in missing) + "\n") if missing else ""


def run_generate(job, host, request):
    """Gateway path, resumable across jobs: the latest output holds every card made so far and the work left."""
    handles = request.get("conversions", [])
    skill, skill_bytes = _skill(job, request)
    system = system_prompt(skill_bytes.decode("utf-8", "replace"), GATEWAY_OUTPUT + _skill_note(skill))
    texts = _renditions(job, handles)
    names = _names(job, handles)
    order = _order(job, request, handles)

    state = {"queue": {}, "done": [], "rejected": {}, "seq": 0}
    previous = request.get("previous")
    if previous:
        folder = job.output(previous)
        try:
            state = json.loads((folder / STATE).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            raise Refusal("run-invalid", detail="the previous generation output") from None
        if (folder / "cards").is_dir():
            shutil.copytree(folder / "cards", job.out_files / "cards", dirs_exist_ok=True)

    slowest = 30.0
    stopped = False
    for sha in order:
        if sha in state["done"] or sha in state["rejected"]:
            continue
        path = texts.get(sha)
        if path is None:
            state["rejected"][sha] = reason("text-unavailable")
            continue
        text = path.read_text(encoding="utf-8")
        queue = state["queue"].get(sha) or [[0, len(text)]]
        while queue:
            if host.budget.near(calls=1, seconds=slowest * 1.5):
                stopped = True
                break
            start, end = queue[0]
            user = (f"Raw file SHA-256: {sha}\nOriginal name: {names.get(sha, sha)}\n"
                    f"Characters {start}–{end} of {len(text)}.\n\n{text[start:end]}")
            began = time.monotonic()
            try:
                reply = host.call("models.generate", system=system, user=user)
                too_long = isinstance(reply, dict) and reply.get("finish") == "length"
            except HostError as error:
                if error.code == "call-budget":
                    stopped = True
                    break
                if error.code != "context-too-long":
                    state["rejected"][sha] = reason("raw-model", detail=error.code)
                    queue = []
                    break
                too_long = True
            slowest = max(slowest, time.monotonic() - began)
            if too_long:
                middle = halve(text, start, end)
                if middle is None:
                    state["rejected"][sha] = reason("raw-paragraph")
                    queue = []
                    break
                queue[0:1] = [[start, middle], [middle, end]]
                continue
            for file_name, card in parse_cards(reply.get("content") or ""):
                state["seq"] += 1
                job.write_file(f"cards/{sha}/{state['seq']}/{file_name}", card)
            queue.pop(0)
        if sha in state["rejected"]:
            shutil.rmtree(job.out_files / "cards" / sha, ignore_errors=True)
            state["queue"].pop(sha, None)
        elif queue:
            state["queue"][sha] = queue
        else:
            state["queue"].pop(sha, None)
            state["done"].append(sha)
        if stopped:
            break
        host.progress(100 * len(state["done"]) // max(1, len(order)))
    job.write_file(STATE, json.dumps(state, ensure_ascii=False))
    cards = len([1 for path in (job.out_files / "cards").rglob("*.md")]) if (job.out_files / "cards").is_dir() else 0
    remaining = [sha for sha in order if sha not in state["done"] and sha not in state["rejected"]]
    return {
        "done": not remaining,
        "processed": len(state["done"]),
        "cards": cards,
        "rejected": [{"sha256": sha, "name": names.get(sha, sha), "reason": item}
                     for sha, item in state["rejected"].items()],
        "remaining": len(remaining),
    }


def split_parts(text, limit):
    """Consecutive parts of at most ``limit`` UTF-8 bytes, cut at paragraph boundaries where possible."""
    parts = []
    current = ""
    for paragraph in re.split(r"(?<=\n\n)", text):
        if len((current + paragraph).encode("utf-8")) <= limit:
            current += paragraph
            continue
        if current:
            parts.append(current)
            current = ""
        while len(paragraph.encode("utf-8")) > limit:
            cut = paragraph.encode("utf-8")[:limit].decode("utf-8", "ignore")
            parts.append(cut)
            paragraph = paragraph[len(cut):]
        current = paragraph
    if current or not parts:
        parts.append(current)
    return parts


def prepare_helper(job, host, request):
    """Write the helper prompt and the rendition parts; return the helper runs the page should start."""
    handles = request.get("conversions", [])
    skill, skill_bytes = _skill(job, request)
    limit = int(request.get("partBytes") or HELPER_PART_BYTES)
    if limit < 1024:
        raise Refusal("run-invalid", detail="partBytes")
    prompt = system_prompt(None, HELPER_OUTPUT + _skill_note(skill))
    job.write_file("prompt.md", prompt)
    job.write_file("SKILL.md", skill_bytes)
    texts = _renditions(job, handles)
    names = _names(job, handles)
    runs = []
    missing = []
    for sha in _order(job, request, handles):
        path = texts.get(sha)
        if path is None:
            missing.append({"sha256": sha, "reason": reason("text-unavailable")})
            continue
        parts = split_parts(path.read_text(encoding="utf-8"), limit)
        files = []
        for number, part in enumerate(parts, 1):
            header = (f"Raw file SHA-256: {sha}\nOriginal name: {names.get(sha, sha)}\n"
                      f"Part {number} of {len(parts)}.\n\n")
            relative = f"parts/{sha}/{number}.txt"
            job.write_file(relative, header + part)
            files.append(relative)
        runs.extend({"sha256": sha, "name": names.get(sha, sha), "part": number, "of": len(files), "input": relative}
                    for number, relative in enumerate(files, 1))
    # The page passes ``prompt`` to helpers.run and, as inputs, this job's output handle with ``skill`` and each run's
    # ``input`` path (staged inputs only, design §2.4).
    return {"prompt": prompt, "skill": "SKILL.md", "runs": runs, "missing": missing}
