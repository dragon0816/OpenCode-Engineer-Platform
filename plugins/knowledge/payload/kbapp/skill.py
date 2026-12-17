"""The data-processing Skill contract (design §2.3).

``SKILL.md`` has a header in the strict subset (the machine part) and a body (the instructions)::

    name: example-instrument-specs
    description: ...
    card-format: oep.card/1
    tags:
      product:
        required: true
      topic:
        multiple: false
        values: [calibration, interface]
      model:              # no options: all defaults
    relations: [part-of, see-also]
    sections:
      - name: Specifications
        required: true

Defaults: a tag is optional, takes many values and has an open vocabulary; a section is optional.

A Skill is never refused (owner, 2026-12-18): ``parse_skill`` reads whatever the person picked. A file that follows the
contract is used and stored unchanged; any other file is read leniently (no header: all instructions with a default
header; unknown keys and unusable values ignored; an unreadable header kept in the instructions; an empty file: the
built-in general Skill) and stored with a conforming header written by ``skill_file``.
"""

import hashlib
import re
from pathlib import Path

from .header import Quoted, needs_quotes, parse_document, parse_header, quote
from .reasons import Refusal
from .text import norm, one_line

NAME = re.compile(r"[a-z][a-z0-9-]{0,39}")
RESERVED_SECTIONS = {"summary", "evidence"}
# The contract keys, plus the common Agent Skill keys a SKILL.md written for a helper may carry (ignored here). Any
# other key is refused, so a misspelt contract key ("section:") is not silently dropped.
SKILL_KEYS = {"name", "description", "card-format", "tags", "relations", "sections",
              "license", "metadata", "allowed-tools", "compatibility", "version"}


class Tag:
    __slots__ = ("name", "required", "multiple", "values")

    def __init__(self, name, required=False, multiple=True, values=None):
        self.name = name
        self.required = required
        self.multiple = multiple
        self.values = values  # None = open vocabulary, else a list of normalized values in declared order

    def as_dict(self):
        result = {"name": self.name, "required": self.required, "multiple": self.multiple}
        if self.values is not None:
            result["values"] = list(self.values)
        return result


class Section:
    __slots__ = ("name", "required")

    def __init__(self, name, required=False):
        self.name = name
        self.required = required


class Skill:
    """A checked Skill: name, description, tags, relation types, sections, its body and the file's SHA-256."""

    def __init__(self, name, description, tags, relations, sections, body, sha256):
        self.name = name
        self.description = description
        self.tags = tags  # dict name -> Tag, in declared order
        self.relations = relations  # list of relation type names
        self.sections = sections  # list of Section, in declared order
        self.body = body
        self.sha256 = sha256
        self.exact = True  # False when read leniently (the stored file is then written by skill_file)

    def summary(self):
        return {
            "name": self.name,
            "description": self.description,
            "sha256": self.sha256,
            "tags": [tag.as_dict() for tag in self.tags.values()],
            "relations": list(self.relations),
            "sections": [{"name": section.name, "required": section.required} for section in self.sections],
            "counts": {"tags": len(self.tags), "relations": len(self.relations), "sections": len(self.sections)},
            "builtin": self.name == BUILTIN_NAME,
        }


def _boolean(value, tag, option):
    if isinstance(value, str) and not isinstance(value, Quoted) and value in ("true", "false"):
        return value == "true"
    raise Refusal("skill-tag-boolean", tag=tag, option=option)


def _tag(name, options):
    if not isinstance(name, str) or not NAME.fullmatch(name):
        raise Refusal("skill-tag-name", tag=name)
    if options is None:
        return Tag(name)
    if not isinstance(options, dict):
        raise Refusal("skill-tags")
    tag = Tag(name)
    for option, value in options.items():
        if option == "required":
            tag.required = _boolean(value, name, option)
        elif option == "multiple":
            tag.multiple = _boolean(value, name, option)
        elif option == "values":
            if not isinstance(value, list) or not value:
                raise Refusal("skill-tag-values", tag=name)
            values = []
            for item in value:
                if not one_line(item, 1, 100) or norm(item) in values:
                    raise Refusal("skill-tag-values", tag=name)
                values.append(norm(item))
            tag.values = values
        else:
            raise Refusal("skill-tag-option", tag=name, option=option)
    return tag


def _parse_strict(raw):
    """The exact contract: a Skill when every part of the file conforms, else Refusal (used to keep a conforming
    file byte for byte)."""
    header, body, _ = parse_document(raw)
    for key in header:
        if key not in SKILL_KEYS:
            raise Refusal("skill-unknown-key", key=key)
    name = header.get("name")
    if not one_line(name, 1, 100):
        raise Refusal("skill-name")
    description = header.get("description", "")
    if description is None or (description and not one_line(description, 0, 4000)):
        raise Refusal("skill-description")
    if header.get("card-format") != "oep.card/1":
        raise Refusal("skill-card-format")

    tags = {}
    declared_tags = header.get("tags")
    if declared_tags is not None:
        if not isinstance(declared_tags, dict):
            raise Refusal("skill-tags")
        for tag_name, options in declared_tags.items():
            tags[tag_name] = _tag(tag_name, options)

    relations = []
    declared_relations = header.get("relations")
    if declared_relations is not None:
        if not isinstance(declared_relations, list) or any(not isinstance(item, str) for item in declared_relations):
            raise Refusal("skill-relations")
        for relation in declared_relations:
            if not NAME.fullmatch(relation) or relation in relations:
                raise Refusal("skill-relation", type=relation)
            relations.append(relation)

    sections = []
    declared_sections = header.get("sections")
    if declared_sections is not None:
        if not isinstance(declared_sections, list):
            raise Refusal("skill-sections")
        seen = set()
        for item in declared_sections:
            if not isinstance(item, dict) or "name" not in item:
                raise Refusal("skill-sections")
            section_name = item["name"]
            if (not one_line(section_name, 1, 60) or section_name != section_name.strip()
                    or section_name.lower() in RESERVED_SECTIONS or section_name in seen):
                raise Refusal("skill-section", name=section_name)
            section = Section(section_name)
            for option, value in item.items():
                if option == "required":
                    section.required = _boolean(value, section_name, option)
                elif option != "name":
                    raise Refusal("skill-section-option", name=section_name, option=option)
            seen.add(section_name)
            sections.append(section)

    return Skill(name.strip(), (description or "").strip(), tags, relations, sections, body.strip("\n"),
                 hashlib.sha256(raw).hexdigest())


# Lenient reading (owner, 2026-12-18): any file the person picks is a usable Skill ----------------------------------

BUILTIN = Path(__file__).resolve().parent.parent / "skills" / "general" / "SKILL.md"
BUILTIN_NAME = "General (built-in)"
FALLBACK_NAME = "Skill"


def builtin_bytes():
    """The general-purpose Skill shipped with the app (used when no Skill, or an empty file, is chosen)."""
    return BUILTIN.read_bytes()


def _decode(raw):
    text = raw.decode("utf-8", "replace")
    if text.startswith("\ufeff"):
        text = text[1:]
    return text.replace("\r\n", "\n").replace("\r", "\n")


def _find_header(lines):
    """(start, end) line indexes of the --- lines around a header after optional blank lines, else None."""
    start = 0
    while start < len(lines) and not lines[start].strip():
        start += 1
    if start >= len(lines) or lines[start].strip() != "---":
        return None
    for index in range(start + 1, len(lines)):
        if lines[index].strip() in ("---", "..."):
            return start, index
    return None


def _top_level_chunks(lines):
    """The header split into blocks that each start with a line at column 0 (with the lines indented under it)."""
    chunks = []
    for number, line in enumerate(lines):
        if line[:1] not in ("", " ", "#") or not chunks:  # a line indented by a tab is its own (unusable) block
            chunks.append([])
        chunks[-1].append((number, line))
    return chunks


def _lenient_header(lines):
    """Parse what can be parsed: the whole header, else each top-level key on its own. Returns (mapping, broken)."""
    try:
        return parse_header(lines, 2), False
    except Refusal:
        pass
    mapping = {}
    broken = False
    for chunk in _top_level_chunks(lines):
        try:
            part = parse_header([line for _, line in chunk], chunk[0][0] + 2)
        except Refusal:
            if any(line.strip() and not line.lstrip().startswith("#") for _, line in chunk):
                broken = True
            continue
        if not isinstance(part, dict):
            broken = True
            continue
        for key, value in part.items():
            mapping.setdefault(key, value)
    return mapping, broken


def _option(value):
    """True / False for a tag or section option written as a boolean (also yes/no), else None (ignored)."""
    if isinstance(value, str):
        lowered = value.strip().lower()
        if lowered in ("true", "yes", "on"):
            return True
        if lowered in ("false", "no", "off"):
            return False
    return None


def _lenient_tags(declared):
    tags = {}
    if not isinstance(declared, dict):
        return tags
    for name, options in declared.items():
        if not isinstance(name, str) or not NAME.fullmatch(name):
            continue
        tag = Tag(name)
        if isinstance(options, dict):
            for option, value in options.items():
                if option in ("required", "multiple") and _option(value) is not None:
                    setattr(tag, option, _option(value))
                elif option == "values" and isinstance(value, list):
                    values = []
                    for item in value:
                        if one_line(item, 1, 100) and norm(item) not in values:
                            values.append(norm(item))
                    tag.values = values or None
        tags[name] = tag
    return tags


def _lenient_relations(declared):
    if isinstance(declared, str):
        declared = [declared]
    relations = []
    for relation in declared if isinstance(declared, list) else []:
        if isinstance(relation, str) and NAME.fullmatch(relation) and relation not in relations:
            relations.append(relation)
    return relations


def _lenient_sections(declared):
    sections = []
    seen = set()
    for item in declared if isinstance(declared, list) else []:
        if isinstance(item, str):
            item = {"name": item}
        if not isinstance(item, dict):
            continue
        name = item.get("name")
        if (not one_line(name, 1, 60) or name != name.strip() or name.lower() in RESERVED_SECTIONS
                or name in seen):
            continue
        section = Section(name)
        if _option(item.get("required")) is not None:
            section.required = _option(item.get("required"))
        seen.add(name)
        sections.append(section)
    return sections


def _lenient(raw, fallback_name):
    text = _decode(raw)
    lines = text.split("\n")
    found = _find_header(lines)
    header, broken = ({}, False) if found is None else _lenient_header(lines[found[0] + 1:found[1]])
    if found is None or broken:
        body = text  # nothing of what the person wrote is dropped
    else:
        body = "\n".join(lines[found[1] + 1:])
    name = header.get("name")
    name = name.strip() if one_line(name, 1, 100) else (fallback_name or "").strip() or FALLBACK_NAME
    description = header.get("description")
    description = description.strip() if one_line(description, 0, 4000) else ""
    return Skill(name, description, _lenient_tags(header.get("tags")), _lenient_relations(header.get("relations")),
                 _lenient_sections(header.get("sections")), body.strip("\n"), hashlib.sha256(raw).hexdigest())


def _fallback_name(name):
    return name.strip()[:100] if one_line(name, 1, 1000) else None


def parse_skill(data, fallback_name=None):
    """Read a SKILL.md (bytes or text) as a Skill. It never refuses (owner, 2026-12-18): a file without a header is all
    instructions; unknown keys and values that do not fit are ignored and their defaults used; a header that cannot be
    read is kept in the instructions; an empty file means the built-in general Skill. ``fallback_name`` names a Skill
    whose header gives no name (the KB's name)."""
    raw = data if isinstance(data, bytes) else data.encode("utf-8")
    if not _decode(raw).strip():
        raw = builtin_bytes()
    try:
        skill = _parse_strict(raw)
        skill.exact = True
        return skill
    except (Refusal, UnicodeError):
        pass
    skill = _lenient(raw, _fallback_name(fallback_name))
    skill.exact = False
    return skill


def _flow(values):
    return "[" + ", ".join(quote(value) if needs_quotes(value, True) else value for value in values) + "]"


def _scalar_text(value):
    return quote(value) if needs_quotes(value) else value


def skill_file(skill):
    """The SKILL.md the KB stores for a Skill read leniently: a conforming header with what was used, then the
    instructions. Stored this way, helpers, older app versions and the strict reader all see the same Skill."""
    out = ["---", "name: " + _scalar_text(skill.name)]
    if skill.description:
        out.append("description: " + _scalar_text(skill.description))
    out.append("card-format: oep.card/1")
    if skill.tags:
        out.append("tags:")
        for tag in skill.tags.values():
            out.append("  " + tag.name + ":")
            if tag.required:
                out.append("    required: true")
            if not tag.multiple:
                out.append("    multiple: false")
            if tag.values:
                out.append("    values: " + _flow(tag.values))
    if skill.relations:
        out.append("relations: " + _flow(skill.relations))
    if skill.sections:
        out.append("sections:")
        for section in skill.sections:
            out.append("  - name: " + _scalar_text(section.name))
            if section.required:
                out.append("    required: true")
    out.append("---")
    return ("\n".join(out) + "\n" + skill.body + "\n").encode("utf-8")


def load_skill(data, fallback_name=None):
    """(Skill, the bytes to store as skill/SKILL.md). A conforming file is stored unchanged."""
    raw = data if isinstance(data, bytes) else data.encode("utf-8")
    skill = parse_skill(raw, fallback_name)
    if skill.exact:
        stored = raw if _decode(raw).strip() else builtin_bytes()
        return skill, stored
    stored = skill_file(skill)
    skill.sha256 = hashlib.sha256(stored).hexdigest()
    return skill, stored


def check_skill(data, fallback_name=None):
    """{ok: True, skill: summary}: what the KB will use from a picked file (it is never refused)."""
    return {"ok": True, "skill": parse_skill(data, fallback_name).summary()}
