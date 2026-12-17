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
"""

import hashlib
import re

from .header import Quoted, parse_document
from .reasons import Refusal, reason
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

    def summary(self):
        return {
            "name": self.name,
            "description": self.description,
            "sha256": self.sha256,
            "tags": [tag.as_dict() for tag in self.tags.values()],
            "relations": list(self.relations),
            "sections": [{"name": section.name, "required": section.required} for section in self.sections],
            "counts": {"tags": len(self.tags), "relations": len(self.relations), "sections": len(self.sections)},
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


def parse_skill(data):
    """Check a SKILL.md (bytes or text). Return a Skill or raise Refusal with the reason."""
    raw = data if isinstance(data, bytes) else data.encode("utf-8")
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


def check_skill(data):
    """Return {ok: True, skill: summary} or {ok: False, reason}; used when the user chooses a Skill."""
    try:
        return {"ok": True, "skill": parse_skill(data).summary()}
    except Refusal as refusal:
        return {"ok": False, "reason": refusal.reason}
    except UnicodeError:
        return {"ok": False, "reason": reason("header-encoding")}
