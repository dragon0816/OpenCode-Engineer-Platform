"""``selection.json``: which raw files and cards the person left out (選用, Knowledge 1.0.1).

A small file at the repository root, committed with ``Kind: settings`` when the person saves the 選用 checkboxes::

    {"format": "oep.kb-selection/1", "rawExcluded": [<sha256>, …], "cardsExcluded": [<card id>, …]}

Everything not listed is used. An excluded raw file is not turned into cards (② 產生卡片 skips it); an excluded card
stays in cards/ unchanged but is left out of the index, so the agent tools never return it. A missing or unreadable
file means nothing is excluded. The card format and kb.json are unchanged.
"""

import json
import re

from .card import valid_id

PATH = "selection.json"
FORMAT = "oep.kb-selection/1"
SHA256 = re.compile(r"[0-9a-f]{64}")


class Selection:
    __slots__ = ("raw_excluded", "cards_excluded")

    def __init__(self, raw_excluded=(), cards_excluded=()):
        self.raw_excluded = set(raw_excluded)
        self.cards_excluded = set(cards_excluded)


def load(repo):
    """The selection staged in ``repo`` (a job's in/repo); empty when the file is missing or not valid."""
    try:
        data = json.loads((repo / PATH).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return Selection()
    if not isinstance(data, dict):
        return Selection()
    raw = [item for item in data.get("rawExcluded") or [] if isinstance(item, str) and SHA256.fullmatch(item)]
    cards = [item for item in data.get("cardsExcluded") or [] if valid_id(item)]
    return Selection(raw, cards)


def dump(selection):
    return json.dumps({"format": FORMAT, "rawExcluded": sorted(selection.raw_excluded),
                       "cardsExcluded": sorted(selection.cards_excluded)}, indent=2) + "\n"
