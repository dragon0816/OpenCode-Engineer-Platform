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
    sections = _check_sections(body, skill, raw_count, reasons)
    if reasons:
        return None, reasons
    return Card(card_id, title.strip(), tags, relations, raw, sections, body), []
