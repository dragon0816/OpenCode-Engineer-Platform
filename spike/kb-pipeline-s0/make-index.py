"""S0 spike: build a synthetic index.sqlite with the schema of KNOWLEDGE_PIPELINE_APP.md §4.

python -I spike/kb-pipeline-s0/make-index.py <out.sqlite> <cards>
Synthetic data only (products X1..X40, fictional text).
"""

import hashlib
import sqlite3
import sys

SCHEMA = """
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE cards (id TEXT PRIMARY KEY, format TEXT NOT NULL, origin TEXT NOT NULL, title TEXT NOT NULL,
  path TEXT NOT NULL, sha256 TEXT NOT NULL, summary TEXT NOT NULL, body TEXT NOT NULL) STRICT;
CREATE TABLE sections (card_id TEXT NOT NULL REFERENCES cards(id), ord INTEGER NOT NULL, name TEXT NOT NULL,
  body TEXT NOT NULL, PRIMARY KEY (card_id, ord)) STRICT;
CREATE TABLE tags (id INTEGER PRIMARY KEY, name TEXT NOT NULL, value TEXT NOT NULL, UNIQUE (name, value)) STRICT;
CREATE TABLE card_tags (card_id TEXT NOT NULL REFERENCES cards(id), tag_id INTEGER NOT NULL REFERENCES tags(id),
  PRIMARY KEY (card_id, tag_id)) STRICT;
CREATE INDEX card_tags_tag ON card_tags (tag_id);
"""


def main(out, count):
    db = sqlite3.connect(out)
    db.executescript(SCHEMA)
    topics = ["calibration", "interface", "safety", "specifications"]
    tag_ids = {}
    for name, values in (("product", [f"X{i}" for i in range(1, 41)]), ("topic", topics)):
        for value in values:
            tag_ids[(name, value)] = db.execute("INSERT INTO tags (name, value) VALUES (?, ?)", (name, value)).lastrowid
    filler = "Synthetic specification text for a fictional bench instrument. " * 40
    for n in range(count):
        product = f"X{n % 40 + 1}"
        topic = topics[n % 4]
        card = f"{product.lower()}-{topic}-{n}"
        body = f"## Summary\n{product} {topic} card {n}.\n\n## Evidence\n> {filler}[raw 1]\n"
        db.execute("INSERT INTO cards VALUES (?, 'oep.card/1', 'import', ?, ?, ?, ?, ?)",
                   (card, f"{product} {topic} {n}", f"cards/{card}.md", hashlib.sha256(body.encode()).hexdigest(),
                    f"{product} {topic} card {n}.", body))
        db.execute("INSERT INTO card_tags VALUES (?, ?)", (card, tag_ids[("product", product)]))
        db.execute("INSERT INTO card_tags VALUES (?, ?)", (card, tag_ids[("topic", topic)]))
    db.commit()
    db.execute("VACUUM")
    db.close()


if __name__ == "__main__":
    main(sys.argv[1], int(sys.argv[2]))
