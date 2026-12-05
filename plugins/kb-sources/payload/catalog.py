# Ported from dragon0816/agentic-engineering-platform feature_plugins/bi_knowledge/python/aep_bi/cards/catalog.py @ 861d0c0ca0813073f3944d4aff88818980beff2a, used with the rights holder's permission
"""Project public schema structure onto OEP's flat review schema."""

import re

ID_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,39}(/[a-z0-9][a-z0-9._-]{0,39}){0,2}$")
VERSION_RE = re.compile(r"^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})(\+[0-9a-f]{12})?$")
TYPE_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,39}$")
FIELD_RE = re.compile(r"^[a-z][a-z0-9_]{0,59}$")
KINDS = {"str", "int", "float", "bool", "date", "enum", "list", "link", "linklist"}


def _text(value, limit):
    return " ".join(value.split())[:limit] if isinstance(value, str) else ""


def _terms(values):
    return ", ".join(_text(value, 60) for value in values[:12] if isinstance(value, str)) if isinstance(values, list) else ""


def _rule(field):
    label = _text(field.get("label"), 100) or field["name"]
    kind = field.get("kind")
    rule = f"{label}, {kind}" if isinstance(kind, str) and kind in KINDS else label
    for title, values in (("allowed", field.get("enum")), ("aliases", field.get("aliases")), ("links to", field.get("link_to"))):
        terms = _terms(values)
        if terms:
            rule += f"; {title}: {terms}"
    note = _text(field.get("description"), 240)
    return (rule + (f"; {note}" if note else ""))[:500]


def _definition(document, field):
    kind = field.get("kind")
    klass = field.get("class")
    if not isinstance(kind, str) or kind not in KINDS:
        return None
    result = {"kind": kind, "class": klass if klass in ("sourced", "judgement", "derived") else "sourced"}
    if field.get("basis") == "inference":
        result["basis"] = "inference"
    options = field.get("enum")
    aliases = document.get("enum_aliases")
    aliases = aliases.get(field["name"]) if isinstance(aliases, dict) else None
    if isinstance(options, list):
        result["options"] = [value for value in options if isinstance(value, str)]
    if isinstance(aliases, dict):
        result["aliases"] = {key: value for key, value in aliases.items() if isinstance(value, str)}
    bounds = field.get("range")
    if isinstance(bounds, list) and len(bounds) == 2 and all(type(value) in (int, float) for value in bounds):
        result["range"] = bounds
    return result


def project(path, document):
    if not isinstance(document, dict):
        return []
    if isinstance(document.get("fields"), list):
        fields = document["fields"]
        if not all(isinstance(field, str) for field in fields):
            return []
        schema_id, version = document.get("id"), document.get("version")
        return [{key: document.get(key) for key in ("id", "version", "fields", "domains")} | {
            "template": {"file": "schemas/" + path, "reference": f"{schema_id}@{version}", "version": version,
                         "cardType": "record", "label": _text(document.get("title"), 100) or str(schema_id),
                         "rules": {field: field for field in fields}, "required": fields},
        }]
    schema_id, version, types = (document.get(key) for key in ("schema_id", "version", "types"))
    if not all(isinstance(value, str) for value in (schema_id, version)) or not isinstance(types, list):
        return []
    paths = {f"{schema_id}@{version}.json", f"{schema_id.replace('/', '__')}@{version}.json"}
    if not ID_RE.fullmatch(schema_id) or not VERSION_RE.fullmatch(version) or path not in paths:
        return []
    result = []
    for entity in types:
        if not isinstance(entity, dict):
            continue
        name, fields = entity.get("name"), entity.get("fields")
        if not isinstance(name, str) or not TYPE_RE.fullmatch(name) or not isinstance(fields, list):
            continue
        if not all(isinstance(field, dict) for field in fields):
            continue
        fields = [field for field in fields if field.get("class") != "derived"]
        names = [field.get("name") for field in fields]
        if names and all(isinstance(field, str) and FIELD_RE.fullmatch(field) for field in names):
            definitions = {field["name"]: definition for field in fields if (definition := _definition(document, field))}
            result.append({"id": f"{schema_id}/{name}", "version": version.replace("+", "-"), "fields": names,
                           "domains": document.get("domains"), "template": {
                               "file": "schemas/" + path, "reference": f"{schema_id}@{version}", "version": version,
                               "cardType": name, "label": _text(entity.get("label"), 100) or name,
                               "rules": {field["name"]: _rule(field) for field in fields},
                               "required": [field["name"] for field in fields if field.get("required", "kind" not in field)],
                               **({"definitions": definitions} if definitions else {}),
                           }})
    return result
