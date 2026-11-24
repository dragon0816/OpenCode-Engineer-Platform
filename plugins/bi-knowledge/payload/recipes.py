# Ported from dragon0816/agentic-engineering-platform feature_plugins/bi_knowledge/python/aep_bi/cards/recipes.py @ 861d0c0ca0813073f3944d4aff88818980beff2a, used with the rights holder's permission
"""Project a labelled source record to field values and their original evidence.

OEP's text recipe uses key/value lines as columns and a converted block as a row.
Like the AEP rule path, the mapping is explicit and a blank cell yields no value.
"""

import re


def _labels(field, rules):
    rule = rules.get(field, field)
    label = re.split(r", (?:str|int|float|bool|date|enum|list|link|linklist)(?=;|$)|; ", rule, maxsplit=1)[0]
    aliases = re.search(r"(?:^|; )aliases: ([^;]+)", rule)
    names = [label, *(aliases.group(1).split(", ") if aliases else []), field]
    return [name.casefold() for name in names]


def records(chunk, fields, labels):
    candidates = []
    for part in chunk:
        cells = {}
        for line in part["text"].splitlines():
            cell = re.fullmatch(r"\s*([^:：]+)[:：]\s*(.+?)\s*", line)
            if cell:
                label, value = cell.groups()
                cells.setdefault(label.strip().casefold(), (value, line.strip()))
        name = next((cells[label][0] for label in _labels("name", labels) if label in cells), None)
        if not name:
            continue
        candidate = {"name": name, "fields": {}}
        for field in fields:
            found = next((cells[label] for label in _labels(field, labels) if label in cells), None)
            if found:
                value, quote = found
                candidate["fields"][field] = {"value": value, "quote": quote, "segment": part["id"]}
        candidates.append(candidate)
    return candidates
