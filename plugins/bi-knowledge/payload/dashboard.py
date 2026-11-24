# Adapted from dragon0816/agentic-engineering-platform aep_bi/cards/analyses.py @ 861d0c0ca0813073f3944d4aff88818980beff2a, used with the rights holder's permission
"""Read-only SQL over a bounded projection of the selected BI knowledge base."""

import json
import math
import sqlite3

_READS = {sqlite3.SQLITE_SELECT, sqlite3.SQLITE_READ, sqlite3.SQLITE_FUNCTION}
_FUNCTIONS = {
    "abs", "avg", "coalesce", "count", "date", "datetime", "group_concat", "ifnull", "instr",
    "json", "json_array_length", "json_extract", "json_type", "length", "like", "lower", "max",
    "min", "nullif", "replace", "round", "strftime", "substr", "sum", "total", "trim", "typeof", "upper",
}


def _authorize(action, first, second, _database, _trigger):
    if action not in _READS:
        return sqlite3.SQLITE_DENY
    if action == sqlite3.SQLITE_READ and first not in ("cards", "fields"):
        return sqlite3.SQLITE_DENY
    if action == sqlite3.SQLITE_FUNCTION and (second or "").lower() not in _FUNCTIONS:
        return sqlite3.SQLITE_DENY
    return sqlite3.SQLITE_OK


def _query(db, given, domain):
    params = {key: value.get("default") for key, value in given["params"].items() if isinstance(value, dict)}
    params.update(domain=domain or params.get("domain", ""), home=domain)
    vm_calls = 0

    def progress():
        nonlocal vm_calls
        vm_calls += 1
        return int(vm_calls > 200)

    db.set_progress_handler(progress, 1000)
    try:
        cursor = db.execute(given["code"], params)
        columns = [value[0][:100] for value in cursor.description or ()]
        rows = []
        size = len(json.dumps(columns))
        for row in cursor.fetchmany(25):
            cells = [value[:300] if isinstance(value, str) else value
                     if value is None or isinstance(value, int) or isinstance(value, float) and math.isfinite(value)
                     else None for value in row]
            size += len(json.dumps(cells))
            if size > 15_000:
                break
            rows.append(cells)
        return {"columns": columns, "rows": rows}
    except sqlite3.Error:
        return {}


def run(cards, domain, queries):
    with sqlite3.connect(":memory:") as db:
        db.executescript("""
            CREATE TABLE cards (id TEXT PRIMARY KEY, entity_type TEXT, canonical_key TEXT, name TEXT, version TEXT);
            CREATE TABLE fields (card_id TEXT, field TEXT, value TEXT, PRIMARY KEY(card_id, field));
        """)
        db.executemany("INSERT INTO cards VALUES (?,?,?,?,?)", (card[:5] for card in cards))
        db.executemany("INSERT INTO fields VALUES (?,?,?)",
                       ((card[0], field, json.dumps(value, ensure_ascii=False)) for card in cards for field, value in card[5].items()))
        db.commit()
        db.execute("PRAGMA query_only=ON")
        db.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, 256_000)
        db.setlimit(sqlite3.SQLITE_LIMIT_COLUMN, 25)
        db.set_authorizer(_authorize)
        return {item["id"]: _query(db, item, domain) for item in queries}
