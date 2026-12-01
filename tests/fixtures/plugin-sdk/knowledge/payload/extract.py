"""Propose glossary cards from an owner-selected text file.

The page creates a review draft (the action's reviewType) and starts this worker with
{"draft": <draft id>} and the selected file. The worker reads the file through the source
broker, builds one card per "Term: definition" line with verbatim quotes as evidence, and
queues the proposal. OEP stages the review after the job succeeds; the owner approves and
publishes it in Review.
"""

import json
import re

LINE = re.compile(r"^[ \t]*([^:\r\n]{1,80}?)[ \t]*:[ \t]*([^\r\n]{1,400}?)[ \t]*\r?$", re.MULTILINE)
MAX_CARDS = 24
MAX_PROPOSAL_BYTES = 24_000


def extract_cards(text, limit=MAX_CARDS):
    """Return glossary cards whose field values are exact substrings of `text`."""
    cards = []
    seen = set()
    for match in LINE.finditer(text):
        term, definition = match.group(1), match.group(2)
        if not term.strip() or not definition.strip() or term.lower() in seen:
            continue
        seen.add(term.lower())
        cards.append({
            "title": term,
            "fields": {
                "term": {"value": term, "quote": term},
                "definition": {"value": definition, "quote": definition},
            },
        })
        if len(cards) >= limit:
            break
    return cards


def fit(cards):
    """Drop trailing cards until the proposal fits the host's size limit."""
    while cards and len(json.dumps({"cards": cards}, ensure_ascii=False, separators=(",", ":")).encode("utf-8")) > MAX_PROPOSAL_BYTES:
        cards = cards[:-1]
    return cards


def run(request):
    from oep_plugin import call, post_event, progress, read_source

    draft = request.get("draft") if isinstance(request, dict) else None
    if not draft:
        raise ValueError("Enter a draft title so the page creates a review draft")
    sources = call("sources.list")
    if not sources:
        raise ValueError("Choose a text file")
    source = sources[0]
    progress(10)
    text = read_source(source["id"]).decode("utf-8")
    cards = fit(extract_cards(text))
    progress(60)
    if not cards:
        return {"cards": 0, "source": source["name"]}
    proposal = cards[0] if len(cards) == 1 else {"cards": cards}
    call("reviews.propose", draft=draft, source=source["id"], proposal=proposal)
    progress(90)
    post_event("example.glossary.proposed", {"cards": len(cards), "source": source["name"]})
    return {"cards": len(cards), "source": source["name"]}
