"""The SQLite index and summary (design §4).

Rebuildable and not committed: ``.index/index.sqlite`` and ``.index/summary.json`` are derived from cards/, raw/ and the
Skill. The job that commits a run builds them in the same job after core returns the new commit id, and writes them
with a message-less ``repo.apply``. Core never opens them; staleness is the app's business: ``meta.built_from`` names
the commit the index reflects.
"""

import hashlib
import json

from . import selection

from . import selection
from datetime import datetime, timezone

from .card import split_sections
from .db import connect_new
from .header import parse_document
from .reasons import Refusal
from .rawname import media_type
from .text import norm

FORMAT = "oep.kb-index/1"
SUMMARY_FORMAT = "oep.kb-summary/1"
SCHEMA = """
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE cards (id TEXT PRIMARY KEY, format TEXT NOT NULL, origin TEXT NOT NULL, title TEXT NOT NULL,
  path TEXT NOT NULL, sha256 TEXT NOT NULL, summary TEXT NOT NULL, body TEXT NOT NULL) STRICT;
CREATE TABLE sections (card_id TEXT NOT NULL REFERENCES cards(id), ord INTEGER NOT NULL, name TEXT NOT NULL,
  body TEXT NOT NULL, PRIMARY KEY (card_id, ord)) STRICT;
CREATE TABLE vocabulary (kind TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (kind, name, value)) STRICT;
CREATE TABLE tags (id INTEGER PRIMARY KEY, name TEXT NOT NULL, value TEXT NOT NULL, UNIQUE (name, value)) STRICT;
CREATE TABLE card_tags (card_id TEXT NOT NULL REFERENCES cards(id), tag_id INTEGER NOT NULL REFERENCES tags(id),
  PRIMARY KEY (card_id, tag_id)) STRICT;
CREATE TABLE relations (from_id TEXT NOT NULL REFERENCES cards(id), type TEXT NOT NULL, to_id TEXT NOT NULL,
  resolved INTEGER NOT NULL, PRIMARY KEY (from_id, type, to_id)) STRICT;
CREATE TABLE raw (path TEXT PRIMARY KEY, sha256 TEXT NOT NULL UNIQUE, bytes INTEGER NOT NULL,
  media_type TEXT NOT NULL, text_chars INTEGER) STRICT;
CREATE TABLE card_raw (card_id TEXT NOT NULL REFERENCES cards(id), n INTEGER NOT NULL, raw_path TEXT NOT NULL
  REFERENCES raw(path), locator TEXT, PRIMARY KEY (card_id, n)) STRICT;
CREATE INDEX card_tags_tag ON card_tags (tag_id);
CREATE INDEX relations_to ON relations (to_id);
"""


def _card_rows(card_id, data):
    """Parse a stored card for the index. Cards in the KB passed the check; a file edited outside the app that no
    longer parses is left out of the index (and listed in the summary)."""
    header, body, _ = parse_document(data)
    text = data.decode("utf-8").replace("\r\n", "\n")
    _, sections = split_sections(body)
    tags = header.get("tags") if isinstance(header.get("tags"), dict) else {}
    relations = [(item.get("type"), item.get("card")) for item in header.get("relations") or []
                 if isinstance(item, dict)]
    raw = [item for item in header.get("raw") or [] if isinstance(item, dict)]
    summary = next((section_text.strip() for name, section_text, _ in sections if name == "Summary"), "")
    title = header.get("title")
    if header.get("id") != card_id or not isinstance(title, str):
        raise Refusal("card-id-file", id=str(header.get("id")), file=card_id + ".md")
    return {
        "id": card_id, "format": str(header.get("format", "")), "origin": str(header.get("origin") or "import"),
        "title": title.strip(), "summary": summary, "body": text, "sha256": hashlib.sha256(data).hexdigest(),
        "sections": [(name, section_text.strip("\n")) for name, section_text, _ in sections],
        "tags": {name: [norm(value) for value in values if isinstance(value, str)]
                 for name, values in tags.items() if isinstance(values, list)},
        "relations": [(kind, target) for kind, target in relations if isinstance(kind, str) and isinstance(target, str)],
        "raw": [(item.get("sha256"), item.get("locator")) for item in raw],
    }


def build(path, cards, raw, texts, skill, kb, head, built_at=None):
    """Write the index to ``path`` and return the summary dict.

    ``cards``: id -> card file bytes; ``raw``: sha256 -> {path, bytes}; ``texts``: sha256 -> rendition character count
    (absent or None when the raw file has no rendition).
    """
    rows = []
    skipped = []
    for card_id in sorted(cards):
        try:
            rows.append(_card_rows(card_id, cards[card_id]))
        except (Refusal, UnicodeError):
            skipped.append(card_id)
    connection = connect_new(path)
    try:
        connection.executescript(SCHEMA)
        built_at = built_at or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        connection.executemany("INSERT INTO meta VALUES (?, ?)", [
            ("format", FORMAT), ("built_from", head or ""), ("skill_sha256", skill.sha256), ("skill_name", skill.name),
            ("built_at", built_at)])
        vocabulary = []
        for name, tag in skill.tags.items():
            vocabulary.append(("tag", name, ""))
            vocabulary += [("tag", name, value) for value in tag.values or []]
        vocabulary += [("relation", name, "") for name in skill.relations]
        vocabulary += [("section", section.name, "") for section in skill.sections]
        connection.executemany("INSERT INTO vocabulary VALUES (?, ?, ?)", vocabulary)
        by_sha = {}
        for sha, item in sorted(raw.items(), key=lambda pair: pair[1]["path"]):
            chars = texts.get(sha)
            connection.execute("INSERT INTO raw VALUES (?, ?, ?, ?, ?)",
                               (item["path"], sha, item["bytes"], media_type(item["path"]), chars))
            by_sha[sha] = item["path"]
        ids = {row["id"] for row in rows}
        tag_ids = {}
        for row in rows:
            connection.execute("INSERT INTO cards VALUES (?, ?, ?, ?, ?, ?, ?, ?)", (
                row["id"], row["format"], row["origin"], row["title"], "cards/" + row["id"] + ".md", row["sha256"],
                row["summary"], row["body"]))
            connection.executemany("INSERT INTO sections VALUES (?, ?, ?, ?)",
                                   [(row["id"], number, name, text) for number, (name, text) in enumerate(row["sections"])])
            for name, values in row["tags"].items():
                for value in values:
                    key = (name, value)
                    if key not in tag_ids:
                        tag_ids[key] = connection.execute("INSERT INTO tags (name, value) VALUES (?, ?)", key).lastrowid
                    connection.execute("INSERT OR IGNORE INTO card_tags VALUES (?, ?)", (row["id"], tag_ids[key]))
            for kind, target in row["relations"]:
                connection.execute("INSERT OR IGNORE INTO relations VALUES (?, ?, ?, ?)",
                                   (row["id"], kind, target, int(target in ids)))
            for number, (sha, locator) in enumerate(row["raw"], 1):
                if sha in by_sha:
                    connection.execute("INSERT INTO card_raw VALUES (?, ?, ?, ?)",
                                       (row["id"], number, by_sha[sha], locator))
        connection.commit()
        summary = _summary(connection, skill, kb, head, len(rows), skipped)
    finally:
        connection.close()
    return summary


def _summary(connection, skill, kb, head, count, skipped):
    def cards_with(sql, *params):
        return connection.execute(sql, params).fetchone()[0]

    tags = []
    for name, tag in skill.tags.items():
        entry = {"name": name, "required": tag.required, "multiple": tag.multiple,
                 "cards": cards_with("SELECT COUNT(DISTINCT ct.card_id) FROM card_tags ct JOIN tags t "
                                     "ON t.id = ct.tag_id WHERE t.name = ?", name)}
        if tag.values is not None:
            entry["values"] = [{"value": value, "cards": cards_with(
                "SELECT COUNT(*) FROM card_tags ct JOIN tags t ON t.id = ct.tag_id WHERE t.name = ? AND t.value = ?",
                name, value)} for value in tag.values]
        tags.append(entry)
    relations = [{"type": kind, "cards": cards_with("SELECT COUNT(DISTINCT from_id) FROM relations WHERE type = ?", kind)}
                 for kind in skill.relations]
    sections = [{"name": section.name, "required": section.required,
                 "cards": cards_with("SELECT COUNT(DISTINCT card_id) FROM sections WHERE name = ?", section.name)}
                for section in skill.sections]
    return {"format": SUMMARY_FORMAT, "id": kb.get("id"), "title": kb.get("title", ""), "about": kb.get("about", ""),
            "built_from": head or "", "skill": skill.name, "cards": count,
            "raw": cards_with("SELECT COUNT(*) FROM raw"), "tags": tags, "relations": relations, "sections": sections,
            "skipped": skipped}


def write(job, host, state, head):
    """Build the index for ``head`` into out/repo/.index and apply it without a message. Returns a status dict."""
    texts = dict(state.get("chars") or {})
    for sha, path in (state.get("texts") or {}).items():
        if path is not None:
            texts[sha] = len(path.read_text(encoding="utf-8").rstrip("\n"))
    # 選用 (selection.json): cards the person left out are not indexed, so the agent tools never return them.
    excluded = selection.load(job.repo).cards_excluded
    cards = {card_id: data for card_id, data in state["cards"].items() if card_id not in excluded}
    job.clear_out_repo()
    try:
        summary = build(job.out_repo / ".index" / "index.sqlite", cards, state["raw"], texts,
                        state["skill"], state["kb"], head)
        job.write_out(".index/summary.json", json.dumps(summary, ensure_ascii=False, indent=1) + "\n")
    except Exception as error:  # a failed build writes nothing; the old index keeps answering for its commit
        job.clear_out_repo()
        return {"ok": False, "error": type(error).__name__}
    from .host import HostError

    try:
        host.call("repo.apply", expectedHead=head)
    except HostError as error:
        return {"ok": False, "error": error.code}
    return {"ok": True, "builtFrom": head, "cards": summary["cards"], "skipped": summary["skipped"]}
