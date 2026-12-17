"""Stage 5 測試 (Knowledge 1.0.3): the question set (題庫) and one benchmark question at a time.

**The question set** is ``questions.json`` at the repository root, committed with ``Kind: settings`` like
``selection.json``, so it is versioned and pushed with the knowledge base. Its shape is the legacy question-set format
(the earlier Knowledge page's export, ``apps/web/src/knowledge-quality.js``), a JSON array::

    [{"id": "q-1", "query": "…", "answer": "…" | null, "class": "answerable", "evidence": ["<card id>", …]}, …]

``class`` is one of ``answerable``, ``no-evidence`` (the knowledge base should not answer), ``conflict`` and
``injection``; ``evidence`` lists the card ids the answer should cite. The card format is unchanged.

**Reading is lenient** (owner policy: never refuse user content): a missing or broken file is an empty set; an item
that cannot be read is skipped and counted; unknown fields are ignored; ``question``/``expected``/``cards``/``type``
are accepted as other names of the four fields. Imports read the legacy JSON, JSON lines, CSV (with or without a header
row) and plain text (one question per line).

**A benchmark question** (``op: ask``) answers like an agent with the oep_kb_* tools: the cards are listed with the
same ``find`` the tool uses (title, tags, summary), ranked by the question's words and tag values, the best ones are
expanded with their related cards (``find`` with ``related``) and read with ``read_card``. The chosen processor then
answers from those cards only (prompts/answer.md); when the question has an expected answer, the same processor judges
agreement with the short fixed prompt prompts/judge.md. Expected cards are checked by a program. On the Gateway model
one job does all of it; with Claude Code or Codex the job returns helper tasks (answer, then judge) like a run chain.
"""

import csv
import io
import json
import re
import unicodedata
import uuid
from pathlib import Path

from .card import valid_id
from .chain import _mark, _marked, failure
from .commit import message, valid_run
from .host import HostError
from .jobdir import walk_files
from .reasons import Refusal
from .tools import Index, find, read_card

PATH = "questions.json"
CLASSES = ("answerable", "no-evidence", "conflict", "injection")
PROMPTS = Path(__file__).resolve().parent.parent / "prompts"
READ_CARDS = 6          # cards ranked by the question's words that are read in full
RELATED_CARDS = 2       # related cards added after the best ones
QUESTION_CHARS = 4000   # a longer question or expected answer is cut (a pasted document is not a question)

# Other names of the question fields, as other tools write them (lenient import).
QUERY_KEYS = ("query", "question", "q", "text", "問題", "題目")
ANSWER_KEYS = ("answer", "expected", "expectedAnswer", "expected_answer", "預期答案", "答案")
EVIDENCE_KEYS = ("evidence", "cards", "expectedCards", "expected_cards", "預期卡片", "卡片")
CLASS_KEYS = ("class", "type", "kind", "題型")
CLASS_NAMES = {"answerable": "answerable", "no-evidence": "no-evidence", "noevidence": "no-evidence",
               "unanswerable": "no-evidence", "none": "no-evidence", "conflict": "conflict", "injection": "injection",
               "可回答": "answerable", "沒有答案": "no-evidence", "無答案": "no-evidence", "知識庫沒有答案": "no-evidence",
               "資料矛盾": "conflict", "互相矛盾": "conflict", "指令注入": "injection"}


def _text(value, limit=QUESTION_CHARS):
    if value is None or isinstance(value, (dict, list, bool)):
        return ""
    return unicodedata.normalize("NFC", str(value)).replace("\r\n", "\n").strip()[:limit]


def _first(item, keys):
    for key in keys:
        if key in item:
            return item[key]
        for name in item:
            if isinstance(name, str) and name.strip().lower() == key.lower():
                return item[name]
    return None


def _card_ids(value):
    if isinstance(value, str):
        value = re.split(r"[,;，、\s]+", value)
    if not isinstance(value, list):
        return []
    ids = []
    for item in value:
        item = item.get("id") if isinstance(item, dict) else item
        if isinstance(item, str) and valid_id(item.strip()) and item.strip() not in ids:
            ids.append(item.strip())
    return ids


def _class(value):
    key = _text(value, 40).lower().replace(" ", "").replace("_", "-")
    return CLASS_NAMES.get(key, CLASS_NAMES.get(key.replace("-", ""), "answerable"))


def _id(value):
    text = _text(value, 80)
    return text if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,79}", text) else ""


def normalize(item):
    """One question in the stored shape, or None when it has no question text. Never raises."""
    if isinstance(item, str):
        item = {"query": item}
    if not isinstance(item, dict):
        return None
    query = _text(_first(item, QUERY_KEYS))
    if not query:
        return None
    answer = _text(_first(item, ANSWER_KEYS)) or None
    return {"id": _id(item.get("id")) or "q-" + uuid.uuid4().hex[:12], "query": query, "answer": answer,
            "class": _class(_first(item, CLASS_KEYS)), "evidence": _card_ids(_first(item, EVIDENCE_KEYS))}


def normalize_all(items):
    """(questions, skipped): every readable question once (a repeated id gets a new one)."""
    questions, skipped, seen = [], 0, set()
    for item in items if isinstance(items, list) else []:
        question = normalize(item)
        if question is None:
            skipped += 1
            continue
        if question["id"] in seen:
            question["id"] = "q-" + uuid.uuid4().hex[:12]
        seen.add(question["id"])
        questions.append(question)
    return questions, skipped


def _items(data):
    """The question items of a parsed JSON value: a list, or the list in ``questions`` (or the first ``sets``)."""
    if isinstance(data, list):
        return data
    if isinstance(data, dict):
        if isinstance(data.get("questions"), list):
            return data["questions"]
        sets = data.get("sets")
        if isinstance(sets, list):
            return [item for entry in sets if isinstance(entry, dict) for item in entry.get("questions") or []]
        if _first(data, QUERY_KEYS) is not None:
            return [data]
    return None


def load(repo):
    """(questions, skipped) of the staged ``questions.json``; a missing or unreadable file is an empty set."""
    try:
        data = json.loads((repo / PATH).read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return [], 0
    return normalize_all(_items(data) or [])


def dump(questions):
    return json.dumps(questions, ensure_ascii=False, indent=2) + "\n"


# ---- import -----------------------------------------------------------------------------------------------------------

def decode(data):
    """Text of an imported file: UTF-8 (with or without BOM), UTF-16 with a BOM, Big5 (cp950, Excel's CSV on
    Traditional Chinese Windows), else UTF-8 with replacement characters."""
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        try:
            return data.decode("utf-16")
        except UnicodeDecodeError:
            pass
    for encoding in ("utf-8-sig", "cp950"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", "replace")


HEADERS = {"query": QUERY_KEYS, "answer": ANSWER_KEYS, "evidence": EVIDENCE_KEYS, "class": CLASS_KEYS, "id": ("id",)}


def _csv(text):
    sample = text[:4096]
    delimiter = "\t" if sample.count("\t") > sample.count(",") else ","
    rows = [row for row in csv.reader(io.StringIO(text), delimiter=delimiter) if any(cell.strip() for cell in row)]
    if not rows:
        return [], 0
    names = {}
    for index, cell in enumerate(rows[0]):
        label = cell.strip().lstrip("﻿").lower()
        for field, keys in HEADERS.items():
            if label in (key.lower() for key in keys) and field not in names:
                names[field] = index
    if "query" in names:
        rows = rows[1:]
    else:
        names = {"query": 0, "answer": 1, "evidence": 2, "class": 3}
    items = [{field: row[index] for field, index in names.items() if index < len(row)} for row in rows]
    return normalize_all(items)


def _json_lines(text):
    items, broken = [], 0
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            items.append(json.loads(line))
        except ValueError:
            broken += 1
    questions, skipped = normalize_all(items)
    return questions, skipped + broken


def parse(name, data):
    """(questions, skipped) of one imported file, chosen by its extension and its first character."""
    text = decode(data)
    stripped = text.lstrip("﻿ \t\r\n")
    suffix = Path(name).suffix.lower()
    if suffix in (".json", ".jsonl", ".ndjson") or stripped[:1] in ("[", "{"):
        try:
            items = _items(json.loads(stripped))
            if items is not None:
                return normalize_all(items)
        except ValueError:
            pass
        return _json_lines(stripped)
    if suffix in (".csv", ".tsv"):
        return _csv(text)
    lines = [line.strip() for line in text.splitlines()]
    return normalize_all([line for line in lines if line and not line.startswith("#")])


def import_job(job, host, request):
    """題庫 → 匯入…: the questions of the picked files (nothing is saved; the page adds them and saves)."""
    questions, skipped, files = [], 0, 0
    for handle in job.staged("picks"):
        paths, _ = walk_files(job.pick(handle))
        for relative, path in paths:
            files += 1
            try:
                found, missed = parse(relative, path.read_bytes())
            except Exception:  # a file this reader cannot handle counts as one skipped item, never a refusal
                found, missed = [], 1
            questions += found
            skipped += missed
    return {"questions": questions, "skipped": skipped, "files": files}


def questions_job(job, host, request):
    """The question set of the KB (staged questions.json)."""
    questions, skipped = load(job.repo)
    return {"questions": questions, "total": len(questions), "skipped": skipped}


def save_job(job, host, request):
    """Save the question set: ``{questions, expectedHead}`` → questions.json in a ``Kind: settings`` commit."""
    run = request.get("run") or "q" + uuid.uuid4().hex[:20]
    if not valid_run(run):
        return failure("run-invalid", detail="run")
    questions, _ = normalize_all(request.get("questions") or [])
    before, _ = load(job.repo)
    if questions == before and ((job.repo / PATH).is_file() or not questions):
        return {"changed": False, "head": request.get("expectedHead"), "questions": questions}
    job.clear_out_repo()
    job.write_out(PATH, dump(questions))
    count = len(questions)
    text = message("settings", run, f"Update the question set ({count} question{'s' if count != 1 else ''})")
    try:
        reply = host.call("repo.apply", message=text, expectedHead=request.get("expectedHead"))
    except HostError as error:
        return failure(error.code)
    head = reply.get("head") if isinstance(reply, dict) else None
    changed = not (isinstance(reply, dict) and reply.get("committed") is False)
    return {"changed": changed, "head": head or request.get("expectedHead"), "questions": questions}


# ---- retrieval (the agent tools' own find and read_card) --------------------------------------------------------------

STOP = {"the", "a", "an", "of", "to", "in", "on", "for", "and", "or", "is", "are", "was", "be", "what", "which", "who",
        "how", "when", "where", "why", "does", "do", "did", "can", "with", "by", "it", "its", "this", "that", "from",
        "as", "at", "about", "there", "any", "much", "many"}
CJK_PARTICLES = set("的了嗎吗呢是有在和與及或")
CJK_STOP = {"什麼", "是否", "多少", "哪些", "哪個", "如何", "可以", "怎麼", "為什", "麼是", "是什", "請問", "的是", "有沒",
            "沒有", "有哪", "是多", "幾個", "嗎？"}
WORD = re.compile(r"[0-9a-zÀ-ɏ]+(?:[-_.][0-9a-zÀ-ɏ]+)*")
CJK = re.compile(r"[㐀-鿿豈-﫿]+")


def _fold(value):
    return unicodedata.normalize("NFKC", value or "").casefold()


def terms(question):
    """Search words of a question: Latin words and numbers (no stop words), and two-character pieces of Chinese text."""
    folded = _fold(question)
    found = []
    for word in WORD.findall(folded):
        if (len(word) >= 2 or word.isdigit()) and word not in STOP and word not in found:
            found.append(word)
    for run in CJK.findall(folded):
        pieces = [run] if len(run) == 2 else [run[index:index + 2] for index in range(len(run) - 1)]
        for piece in pieces:
            if piece not in CJK_STOP and not CJK_PARTICLES & set(piece) and piece not in found:
                found.append(piece)
    return found


def _catalogue(index):
    """Every card of the index as ``oep_kb_find`` lists it (id, title, tags, summary), page by page."""
    cards, cursor = [], None
    while True:
        args = {"kb": ""}
        if cursor:
            args["cursor"] = cursor
        page = find(index, args, None)
        cards += page["cards"]
        cursor = page.get("next")
        if not cursor:
            return cards


def rank(cards, question):
    """Cards scored by the question: a tag value named in the question (as a tag filter) 4, a word in the title 3,
    in a tag value 2, in the summary 1. Only cards with a score, best first."""
    words = terms(question)
    folded = _fold(question)
    scored = []
    for card in cards:
        title = _fold(card.get("title"))
        summary = _fold(card.get("summary"))
        values = [_fold(value) for values in (card.get("tags") or {}).values() for value in values]
        score = sum(4 for value in values if len(value) >= 2 and value in folded)
        for word in words:
            score += 3 if word in title else 0
            score += 2 if any(word in value for value in values) else 0
            score += 1 if word in summary else 0
        if score:
            scored.append((score, card))
    scored.sort(key=lambda item: (-item[0], _fold(item[1].get("title")), item[1]["id"]))
    return [card for _, card in scored]


def _read(index, card_id):
    """A card's full text with ``read_card`` (all its pages)."""
    text, cursor = "", None
    while True:
        args = {"kb": "", "id": card_id}
        if cursor:
            args["cursor"] = cursor
        page = read_card(index, args, None)
        text += page.get("text", "")
        cursor = page.get("next")
        if not cursor:
            return page.get("title") or card_id, text


def retrieve(index, question):
    """[{id, title, text}] the answer may use: the best-ranked cards, then cards related to the two best."""
    chosen = [card["id"] for card in rank(_catalogue(index), question)[:READ_CARDS]]
    related = []
    for card_id in chosen[:2]:
        for card in find(index, {"kb": "", "related": {"card": card_id}}, None)["cards"]:
            if card["id"] not in chosen and card["id"] not in related:
                related.append(card["id"])
    cards = []
    for card_id in chosen + related[:RELATED_CARDS]:
        try:
            title, text = _read(index, card_id)
        except Refusal:
            continue
        cards.append({"id": card_id, "title": title, "text": text})
    return cards


# ---- answering and judging ----------------------------------------------------------------------------------------

ANSWER_HELPER = ("\n\n# Input and output\n\nThe question and the cards are in the input file `question.md`. Write your "
                 "reply, in the form above, as the only file `answer.md` in your output folder.\n")
JUDGE_HELPER = ("\n\n# Input and output\n\nThe question, the expected answer and the answer are in the input file "
                "`judge.md`. Write your reply as the only file `verdict.md` in your output folder.\n")


def prompt(name):
    return (PROMPTS / name).read_text(encoding="utf-8")


def question_text(question, cards):
    parts = [f"# Question\n\n{question['query']}\n", "# Cards\n"]
    if not cards:
        parts.append("(The search found no cards for this question.)\n")
    for card in cards:
        parts.append(f"## Card `{card['id']}`: {card['title']}\n\n{card['text'].strip()}\n")
    return "\n".join(parts)


def judge_text(question, answer):
    return (f"# Question\n\n{question['query']}\n\n# Expected answer\n\n{question['answer']}\n\n"
            f"# Answer\n\n{answer or '(no answer)'}\n")


FIELD = re.compile(r"^\s*[*_`#>\s]*(found|cards)[*_`\s]*\s*[:：]\s*(.*?)\s*$", re.I)


def parse_answer(text):
    """{answer, cards, found} from a reply in the answer form. Lenient: without the form, the text is the answer."""
    text = (text or "").replace("\r\n", "\n").strip()
    fence = re.fullmatch(r"```[a-zA-Z]*\n(.*)\n```", text, re.S)
    if fence:
        text = fence.group(1).strip()
    found, cards, body = None, [], []
    for line in text.split("\n"):
        match = FIELD.match(line)
        if match and match.group(1).lower() == "found" and found is None:
            value = _fold(match.group(2)).strip("*_` ")
            found = not (value.startswith(("no", "false", "否", "沒有", "无", "無")))
            continue
        if match and match.group(1).lower() == "cards" and not cards:
            cards = [] if _fold(match.group(2)).strip("*_` ") in ("", "none", "-", "無", "无") else \
                _card_ids(match.group(2).replace("`", "").replace("[", " ").replace("]", " "))
            continue
        body.append(line)
    answer = "\n".join(body).strip()
    if found is None:
        found = bool(answer)
    return {"answer": answer, "cards": cards, "found": found}


VERDICT = re.compile(r"\b(yes|no)\b|(是|否|一致|不一致)", re.I)


def parse_verdict(text):
    """(agrees, reason): True, False or None (the reply says neither) and the rest of the reply."""
    text = (text or "").strip()
    match = VERDICT.search(text[:200])
    if not match:
        return None, text[:300]
    word = (match.group(1) or match.group(2)).lower()
    agrees = word in ("yes", "是", "一致")
    rest = text[match.end():].lstrip(" \t\n.,:：，-—*`").rstrip()
    return agrees, rest[:300]


def grade(question, parsed, verdict=None):
    """``{checks: {refusal, cards, answer}, match}``: the checks that apply (None when not) and whether it matches."""
    cited = parsed["cards"]
    if question["class"] == "no-evidence":
        # The right answer is that the knowledge base does not have it.
        refused = parsed["found"] is False
        return {"checks": {"refusal": {"ok": refused}, "cards": None, "answer": None}, "match": refused}
    cards = None
    if question["evidence"]:
        missing = [card for card in question["evidence"] if card not in cited]
        cards = {"ok": not missing, "missing": missing}
    answer = None
    if question["answer"]:
        agrees, reason = verdict if verdict else (False if not parsed["found"] else None, "")
        answer = {"ok": agrees, "reason": reason}
    checks = [check for check in (cards, answer) if check is not None]
    match = all(check["ok"] is True for check in checks) if checks else bool(parsed["found"])
    return {"checks": {"refusal": None, "cards": cards, "answer": answer}, "match": match}


def _result(index, question, parsed, retrieved, verdict=None):
    known = {}
    for card_id in parsed["cards"]:
        row = index.db.execute("SELECT title FROM cards WHERE id = ?", (card_id,)).fetchone()
        known[card_id] = row["title"] if row else None
    return dict(grade(question, parsed, verdict), id=question["id"], answer=parsed["answer"], found=parsed["found"],
                cited=[{"id": card_id, "title": title or card_id, "known": title is not None}
                       for card_id, title in known.items()],
                retrieved=retrieved)


def _helper_text(job, handles, exclude=()):
    """The Markdown a helper wrote (its output's .md files, in name order)."""
    parts = []
    for handle in handles:
        if handle in exclude:
            continue
        files, _ = walk_files(job.output(handle))
        for relative, path in sorted(files):
            if relative.lower().endswith(".md"):
                parts.append(path.read_text(encoding="utf-8", errors="replace"))
    return "\n\n".join(parts)


def _generate(host, system, user):
    reply = host.call("models.generate", system=system, user=user)
    return (reply.get("content") if isinstance(reply, dict) else "") or ""


def ask_job(job, host, request):
    """One benchmark question (stage 5). ``{question, processor}`` → ``{summary: result}``, or helper tasks first."""
    question = normalize(request.get("question"))
    processor = request.get("processor") or "gateway"
    if question is None or processor not in ("gateway", "claude-code", "codex"):
        return failure("run-invalid", detail="question")
    run = request.get("run") or "b" + uuid.uuid4().hex[:20]
    if not valid_run(run):
        return failure("run-invalid", detail="run")
    step = request.get("step") or "start"
    seq = int(request.get("seq") or 0)
    _mark(job, run, step, seq)
    _, helpers = _marked(job, run)
    base = {"op": "ask", "question": question, "processor": processor, "run": run, "seq": seq + 1}
    try:
        index = Index(job)
    except Refusal as refusal:
        return dict(failure(refusal.reason["code"]), reason=refusal.reason)
    try:
        if step == "start":
            cards = retrieve(index, question["query"])
            if processor != "gateway":
                job.write_file("question.md", question_text(question, cards))
                return {"next": {"input": dict(base, step="answered", retrieved=len(cards)), "picks": False,
                                 "stage": [".index/index.sqlite"], "helperPrompt": prompt("answer.md") + ANSWER_HELPER,
                                 "helpers": [{"label": question["query"][:80],
                                              "inputs": [{"output": "$self", "path": "question.md"}]}]}}
            parsed = None
            while parsed is None:
                try:
                    parsed = parse_answer(_generate(host, prompt("answer.md"), question_text(question, cards)))
                except HostError as error:
                    # Too long for the model: answer from fewer cards, down to none.
                    if error.code != "context-too-long" or not cards:
                        return failure(error.code)
                    cards = cards[:len(cards) // 2]
            verdict = None
            if question["answer"] and parsed["found"] and question["class"] != "no-evidence":
                try:
                    verdict = parse_verdict(_generate(host, prompt("judge.md"), judge_text(question, parsed["answer"])))
                except HostError as error:
                    return failure(error.code)
            return {"summary": _result(index, question, parsed, len(cards), verdict)}
        if step == "answered":
            parsed = parse_answer(_helper_text(job, helpers))
            retrieved = int(request.get("retrieved") or 0)
            if question["answer"] and parsed["found"] and question["class"] != "no-evidence":
                job.write_file("judge.md", judge_text(question, parsed["answer"]))
                return {"next": {"input": dict(base, step="judged", retrieved=retrieved, parsed=parsed,
                                               answerOutputs=helpers), "picks": False,
                                 "stage": [".index/index.sqlite"], "helperPrompt": prompt("judge.md") + JUDGE_HELPER,
                                 "helpers": [{"label": question["query"][:80],
                                              "inputs": [{"output": "$self", "path": "judge.md"}]}]}}
            return {"summary": _result(index, question, parsed, retrieved)}
        if step == "judged":
            parsed = request.get("parsed") if isinstance(request.get("parsed"), dict) else {}
            parsed = {"answer": _text(parsed.get("answer"), 200000), "cards": _card_ids(parsed.get("cards")),
                      "found": parsed.get("found") is not False}
            earlier = [item for item in request.get("answerOutputs") or [] if isinstance(item, str)]
            verdict = parse_verdict(_helper_text(job, helpers, exclude=earlier))
            return {"summary": _result(index, question, parsed, int(request.get("retrieved") or 0), verdict)}
        return failure("run-invalid", detail="step")
    except Refusal as refusal:
        return dict(failure(refusal.reason["code"]), reason=refusal.reason)
    finally:
        index.close()
