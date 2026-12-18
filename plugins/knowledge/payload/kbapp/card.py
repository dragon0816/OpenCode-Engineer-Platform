"""The card format ``oep.card/1`` and its check against a KB's Skill (design §2.2).

``check_card`` returns every reason it finds (a header that cannot be parsed gives one reason), so the page can list
what to fix. A card that passes is returned as a ``Card`` whose header the app rewrites on placement (``origin`` and
``raw[].path`` are written by the app, never taken from input).
"""

import re

from .header import dump_header, parse_document
from .reasons import Refusal, reason
from .text import norm, one_line

FORMAT = "oep.card/1"
ID = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
# Windows device names, the same set as core's reservedDevice (apps/adapter/src/agent-plugins/files.ts); a contract
# test keeps the two equal. Card ids are lowercase ASCII, so only con … lpt9 can occur, but one set serves every name.
RESERVED_IDS = ({"con", "prn", "aux", "nul", "conin$", "conout$"}
                | {prefix + digit for prefix in ("com", "lpt") for digit in "0123456789¹²³"})


def reserved_name(name):
    """Whether a file or folder name is a Windows device name, alone or with an extension (``con.md``, ``nul .txt``)."""
    return name.split(".", 1)[0].rstrip(" ").lower() in RESERVED_IDS
CARD_KEYS = ("format", "id", "title", "origin", "tags", "relations", "raw")
SHA256 = re.compile(r"[0-9a-f]{64}")
FENCE = re.compile(r" {0,3}(`{3,}|~{3,})")
HEADING = re.compile(r"##(?: (.*))?")
CITE = re.compile(r"\[raw ([1-9][0-9]*)(?:, ([^\]\n]+))?\][ \t]*")


def valid_id(value):
    return isinstance(value, str) and 1 <= len(value) <= 80 and bool(ID.fullmatch(value))


class Card:
    """A card that passed the check."""

    def __init__(self, card_id, title, tags, relations, raw, sections, body):
        self.id = card_id
        self.title = title
        self.tags = tags  # dict tag -> list of normalized values (declared tag order, no empty lists)
        self.relations = relations  # list of (type, card)
        self.raw = raw  # list of {"sha256", "locator"?}
        self.sections = sections  # list of (name, text)
        self.body = body  # the Markdown after the header, unchanged
        self.origin = None

    @property
    def summary(self):
        return dict(self.sections)["Summary"].strip()

    def render(self, origin, raw_paths):
        """The card file the app stores: the canonical header with ``origin`` and raw paths, then the body."""
        header = {"format": FORMAT, "id": self.id, "title": self.title, "origin": origin}
        if self.tags:
            header["tags"] = {name: list(values) for name, values in self.tags.items()}
        if self.relations:
            header["relations"] = [{"type": kind, "card": target} for kind, target in self.relations]
        entries = []
        for item in self.raw:
            entry = {"sha256": item["sha256"], "path": raw_paths[item["sha256"]]}
            if item.get("locator"):
                entry["locator"] = item["locator"]
            entries.append(entry)
        header["raw"] = entries
        body = self.body if self.body.endswith("\n") else self.body + "\n"
        return "---\n" + dump_header(header) + "---\n" + body


def split_sections(body):
    """Split a card body into (text before the first section, [(name, text, line index)]).

    A section starts at a line ``## <name>`` at column 0 outside fenced code blocks; ``###`` and deeper are content.
    """
    lines = body.split("\n")
    preamble = []
    sections = []
    fence = None
    for index, line in enumerate(lines):
        if fence is None:
            opened = FENCE.match(line)
            if opened:
                fence = opened.group(1)
            else:
                heading = HEADING.fullmatch(line.rstrip(" "))
                if heading:
                    name = re.sub(r"(?:^| +)#+$", "", (heading.group(1) or "").strip()).strip()
                    sections.append([name, [], index])
                    continue
        else:
            closed = FENCE.match(line)
            if closed and closed.group(1)[0] == fence[0] and len(closed.group(1)) >= len(fence) and \
                    not line.strip(" ").strip(fence[0]):
                fence = None
        (sections[-1][1] if sections else preamble).append(line)
    return "\n".join(preamble), [(name, "\n".join(text), index) for name, text, index in sections]


def _check_evidence(text, raw_count, reasons):
    blocks = []
    current = []
    for line in text.split("\n"):
        if line.strip() == "":
            if current:
                blocks.append(current)
                current = []
        elif line.startswith(">"):
            current.append(line)
        else:
            reasons.append(reason("card-evidence-text"))
            return
    if current:
        blocks.append(current)
    if not blocks:
        reasons.append(reason("card-evidence-empty"))
        return
    for number, block in enumerate(blocks, 1):
        last = block[-1]
        match = None
        for match in CITE.finditer(last):
            pass
        if match is None or match.end() != len(last):
            reasons.append(reason("card-evidence-cite", block=number))
        elif not 1 <= int(match.group(1)) <= raw_count:
            reasons.append(reason("card-evidence-range", block=number, n=match.group(1), count=raw_count))


def _check_tags(tags, skill, reasons):
    result = {}
    if tags is None:
        tags = {}
    if not isinstance(tags, dict):
        reasons.append(reason("card-tags-map"))
        return result
    for name, values in tags.items():
        if name not in skill.tags:
            reasons.append(reason("card-tag-undeclared", tag=name))
            continue
        if not isinstance(values, list):
            reasons.append(reason("card-tag-list", tag=name))
            continue
        normalized = []
        for value in values:
            if not one_line(value, 1, 100):
                reasons.append(reason("card-tag-value", tag=name))
                continue
            value = norm(value)
            if value in normalized:
                reasons.append(reason("card-tag-repeated", tag=name, value=value))
                continue
            normalized.append(value)
        result[name] = normalized
    ordered = {}
    for name, tag in skill.tags.items():
        values = result.get(name, [])
        if tag.required and not values and name not in [r["params"].get("tag") for r in reasons]:
            reasons.append(reason("card-tag-required", tag=name))
        if not tag.multiple and len(values) > 1:
            reasons.append(reason("card-tag-single", tag=name))
        if tag.values is not None:
            for value in values:
                if value not in tag.values:
                    reasons.append(reason("card-tag-closed", tag=name, value=value))
        if values:
            ordered[name] = values
    return ordered


def _check_relations(relations, card_id, skill, reasons):
    result = []
    if relations is None:
        return result
    if not isinstance(relations, list):
        reasons.append(reason("card-relations"))
        return result
    for item in relations:
        if not isinstance(item, dict) or set(item) != {"type", "card"}:
            reasons.append(reason("card-relations"))
            continue
        kind, target = item["type"], item["card"]
        if kind not in skill.relations:
            reasons.append(reason("card-relation-type", type=kind))
            continue
        if not valid_id(target) or target == card_id:
            reasons.append(reason("card-relation-card", card=target))
            continue
        if (kind, target) in result:
            reasons.append(reason("card-relation-duplicate", type=kind, card=target))
            continue
        result.append((kind, target))
    return result


def _check_raw(raw, known_raw, reasons):
    result = []
    if not isinstance(raw, list) or not raw:
        reasons.append(reason("card-raw"))
        return result
    for number, item in enumerate(raw, 1):
        if not isinstance(item, dict) or "sha256" not in item:
            reasons.append(reason("card-raw"))
            continue
        bad_keys = [key for key in item if key not in ("sha256", "path", "locator")]
        if bad_keys:
            reasons.append(reason("card-raw-key", n=number, key=bad_keys[0]))
            continue
        sha = item["sha256"]
        if not isinstance(sha, str) or not SHA256.fullmatch(sha):
            reasons.append(reason("card-raw-sha", n=number))
            continue
        entry = {"sha256": sha}
        locator = item.get("locator")
        if locator is not None:
            if not one_line(locator, 0, 100):
                reasons.append(reason("card-raw-locator", n=number))
                continue
            if locator.strip():
                entry["locator"] = locator.strip()
        if sha not in known_raw:
            reasons.append(reason("card-raw-missing", short=sha[:12], sha256=sha))
            continue
        result.append(entry)
    return result


def _check_sections(body, skill, raw_count, reasons):
    preamble, sections = split_sections(body)
    if preamble.strip():
        reasons.append(reason("card-before-sections"))
    order = ["Summary", "Evidence"] + [section.name for section in skill.sections]
    required = {"Summary", "Evidence"} | {section.name for section in skill.sections if section.required}
    seen = []
    last = -1
    result = []
    for name, text, _ in sections:
        if name not in order:
            reasons.append(reason("card-section-undeclared", name=name))
            continue
        if name in seen:
            reasons.append(reason("card-section-repeated", name=name))
            continue
        position = order.index(name)
        if position < last:
            reasons.append(reason("card-section-order", name=name))
        last = max(last, position)
        seen.append(name)
        result.append((name, text))
    for name in order:
        if name in required and name not in seen:
            reasons.append(reason("card-section-missing", name=name))
    texts = dict(result)
    if "Summary" in texts and not 1 <= len(texts["Summary"].strip()) <= 2000:
        reasons.append(reason("card-summary"))
    if "Evidence" in texts:
        _check_evidence(texts["Evidence"], raw_count, reasons)
    return result


# ---- 1.0.6: normalising what models often get slightly wrong ---------------------------------------------------------
# Field test: cards were refused because `## Evidence` came after a Skill section, or because a citation was written
# `[Raw 1]`, `(raw 1, p. 3)`, `[raw1]` or on its own line. When the content is there, the card is rewritten into the
# exact format (still oep.card/1) instead of being refused; only content that is really missing refuses a card.
SECTION_ALIASES = {"summary": "Summary", "摘要": "Summary", "重點": "Summary",
                   "evidence": "Evidence", "依據": "Evidence", "證據": "Evidence", "引文": "Evidence", "出處": "Evidence"}
# [raw 1], [Raw1], (raw 1, p. 3), [raw: 2 p. 4], [raw, p. 3], [raw]; never "(raw material)".
LOOSE_CITE = re.compile(r"[\[(（]\s*raw\s*[:#]?\s*(?:([0-9]+)\s*(?:[,;:，；、]?\s*([^\])）\n]*?))?"
                        r"|[,;:，；、]\s*([^\])）\n]*?))?\s*[\])）]", re.I)
TITLE_LINE = re.compile(r"#{1,6}(?:\s.*)?")
LIST_MARK = "-–—* "


def _section_name(name, skill):
    """The declared section a heading means (case, a trailing colon and the Chinese names of Summary and Evidence
    do not matter), or None."""
    plain = name.strip().rstrip(":：").strip()
    declared = [section.name for section in skill.sections]
    if plain in ("Summary", "Evidence") or plain in declared:
        return plain
    folded = plain.casefold()
    if folded in SECTION_ALIASES:
        return SECTION_ALIASES[folded]
    for section in declared:
        if section.casefold() == folded:
            return section
    return None


def _evidence_ok(text, raw_count):
    reasons = []
    _check_evidence(text, raw_count, reasons)
    return not reasons


def _strip_cites(line):
    line = LOOSE_CITE.sub("", line)
    line = re.sub(r"[ \t]+([.。,，;；])?[ \t]*$", lambda match: match.group(1) or "", line).rstrip()
    return re.sub(r"([.。!！?？])[.。]$", r"\1", line)  # "Q. [raw 1]." leaves "Q.." otherwise


def normalize_evidence(text, raw_count):
    """``text`` (the Evidence section) in the exact format, or None when a citation cannot be resolved without
    guessing (several raw files and no usable number)."""
    blocks = []
    current = None
    for line in text.split("\n"):
        stripped = line.strip()
        if not stripped:
            current = None
            continue
        bare = stripped.lstrip(LIST_MARK)
        if not stripped.startswith(">") and current is not None and LOOSE_CITE.fullmatch(bare):
            current.append(bare)  # the citation on its own line under the quote
            continue
        content = stripped[1:].lstrip() if stripped.startswith(">") else stripped
        if current is None:
            current = []
            blocks.append(current)
        current.append(content)
    if not blocks:
        return None
    result = []
    for block in blocks:
        number = locator = None
        for match in LOOSE_CITE.finditer("\n".join(block)):
            number, locator = match.group(1), (match.group(2) or match.group(3) or "").strip()
        if number is None and raw_count == 1:
            number = "1"
        if number is None or not 1 <= int(number) <= raw_count:
            return None
        lines = [_strip_cites(line) for line in block]
        while lines and not lines[-1]:
            lines.pop()
        if not lines:
            lines = [""]
        cite = f"[raw {int(number)}, {locator}]" if locator else f"[raw {int(number)}]"
        lines[-1] = (lines[-1] + " " + cite).strip()
        result.append("\n".join(("> " + line) if line else ">" for line in lines))
    return "\n\n".join(result)


def normalize_body(body, skill, raw_count):
    """The card body with its sections in the required order (Summary, Evidence, then the Skill's sections in the
    Skill's order), known headings spelled as declared and the citations in the exact form. The body is returned
    unchanged when it already conforms, and when a fix would need a guess (an undeclared or repeated section, text
    before the first section next to a Summary, a citation that names no raw file): the check then says why."""
    preamble, sections = split_sections(body)
    named = []
    for name, text, _ in sections:
        canonical = _section_name(name, skill)
        if canonical is None or canonical in [item[0] for item in named]:
            return body
        named.append((canonical, text))
    changed = any(name != original for (name, _), (original, _, _) in zip(named, sections))
    if preamble.strip():
        kept = [line for line in preamble.split("\n") if not TITLE_LINE.fullmatch(line.strip())]
        if "\n".join(kept).strip():
            if "Summary" in [name for name, _ in named]:
                return body
            named.insert(0, ("Summary", "\n".join(kept)))  # the summary written without its heading
        changed = True  # a title line above the sections only repeats the header's title: it is dropped
    order = ["Summary", "Evidence"] + [section.name for section in skill.sections]
    ordered = sorted(named, key=lambda item: order.index(item[0]))
    changed = changed or [name for name, _ in ordered] != [name for name, _ in named]
    texts = []
    for name, text in ordered:
        if name == "Evidence" and not _evidence_ok(text, raw_count):
            fixed = normalize_evidence(text, raw_count)
            if fixed is not None:
                text = "\n" + fixed + "\n"
                changed = True
        texts.append((name, text))
    if not changed:
        return body
    parts = [f"## {name}\n" + text.strip("\n") + "\n" for name, text in texts]
    return ("\n" if body.startswith("\n") else "") + "\n".join(parts)


def check_card(data, file_name, skill, known_raw):
    """Check one card file against the format and the Skill.

    ``file_name`` is the card's file name (``<id>.md``); ``known_raw`` holds the SHA-256s of raw files in the KB or
    in the same run. Returns ``(Card, [])`` or ``(None, [reasons])``.
    """
    if not file_name.lower().endswith(".md"):
        return None, [reason("card-not-md")]
    try:
        header, body, _ = parse_document(data)
    except Refusal as refusal:
        return None, [refusal.reason]
    reasons = []
    for key in header:
        if key not in CARD_KEYS:
            reasons.append(reason("card-unknown-key", key=key))
    if header.get("format") != FORMAT:
        reasons.append(reason("card-format"))
    card_id = header.get("id")
    if not valid_id(card_id):
        reasons.append(reason("card-id", id=card_id if isinstance(card_id, str) else ""))
    elif card_id in RESERVED_IDS:
        reasons.append(reason("card-id-reserved", id=card_id))
    elif file_name[:-3] != card_id:
        reasons.append(reason("card-id-file", id=card_id, file=file_name))
    title = header.get("title")
    if not one_line(title, 1, 200):
        reasons.append(reason("card-title"))
    tags = _check_tags(header.get("tags"), skill, reasons)
    relations = _check_relations(header.get("relations"), card_id, skill, reasons)
    raw = _check_raw(header.get("raw"), known_raw, reasons)
    raw_count = len(header["raw"]) if isinstance(header.get("raw"), list) else 0
    # 1.0.6: section order, heading spelling and citation variants are fixed rather than refused; the card that is
    # stored is the normalised one (Card.body).
    body = normalize_body(body, skill, raw_count)
    sections = _check_sections(body, skill, raw_count, reasons)
    if reasons:
        return None, reasons
    return Card(card_id, title.strip(), tags, relations, raw, sections, body), []
