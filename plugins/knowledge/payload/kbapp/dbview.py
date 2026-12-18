"""④ 產出知識庫 → 資料庫內容 (1.0.5): what is inside the staged SQLite index, read-only.

| op | answer |
| --- | --- |
| ``db-tables`` | ``{builtFrom, tables: [{name, rows, columns}]}`` |
| ``db-rows`` (``table``, ``sort``, ``desc``, ``offset``) | one page of a table, sorted by one column |
| ``db-query`` (``sql``) | the rows of one read-only statement, at most ``QUERY_ROWS`` |

The page stages ``.index/index.sqlite``. These are safety limits on the database, not checks of the person's content:
the file is opened read-only (``mode=ro`` URI), ``PRAGMA query_only`` is on, an authorizer allows reading only (no
ATTACH, PRAGMA, writes or schema changes) and only one statement runs. A query that SQLite refuses is answered
``{failed: {kind, message}}`` with SQLite's own message, which the page shows as plain text.
"""

import sqlite3

from .chain import failure
from .db import connect_readonly

ROW_PAGE = 50  # rows of one db-rows page
QUERY_ROWS = 500  # rows a db-query answers at most ("顯示前 N 列")
CELL_CHARS = 2000  # characters of one text cell; longer text is cut and marked
ANSWER_BYTES = 160 * 1024  # the rows of one answer, so it stays inside the 192 KiB worker frame

# What the authorizer lets a statement do: read tables and columns, call functions, recurse in a CTE.
_ALLOWED = {sqlite3.SQLITE_SELECT, sqlite3.SQLITE_READ, sqlite3.SQLITE_FUNCTION, getattr(sqlite3, "SQLITE_RECURSIVE", 33)}


def _open(job):
    path = job.repo / ".index" / "index.sqlite"
    if not path.is_file():
        return None
    connection = connect_readonly(path)
    connection.row_factory = None
    connection.execute("PRAGMA query_only = ON")
    return connection


def _tables(connection):
    return [row[0] for row in connection.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")]


def _columns(connection, table):
    return [row[1] for row in connection.execute("SELECT * FROM pragma_table_info(?)", (table,))]


def _quoted(name):
    return '"' + name.replace('"', '""') + '"'


def cell(value):
    """A value as the page shows it: numbers and NULL as they are, text cut at CELL_CHARS, a BLOB by its size."""
    if value is None or isinstance(value, (int, float)):
        if isinstance(value, int) and abs(value) > 2 ** 53:
            return str(value)
        return value
    if isinstance(value, (bytes, bytearray, memoryview)):
        return {"blob": len(bytes(value))}
    text = str(value)
    if len(text) > CELL_CHARS:
        return {"text": text[:CELL_CHARS], "cut": len(text)}
    return text


def _fitted(rows):
    """Rows up to ANSWER_BYTES (UTF-8 of their JSON); returns (rows, cut)."""
    import json
    kept, size = [], 0
    for row in rows:
        size += len(json.dumps(row, ensure_ascii=False).encode("utf-8")) + 1
        if size > ANSWER_BYTES and kept:
            return kept, True
        kept.append(row)
    return kept, False


def tables_job(job, host, request):
    connection = _open(job)
    if connection is None:
        return failure("index-unavailable")
    try:
        meta = {}
        try:
            meta = dict(connection.execute("SELECT key, value FROM meta").fetchall())
        except sqlite3.Error:
            pass
        tables = []
        for name in _tables(connection):
            rows = connection.execute("SELECT COUNT(*) FROM " + _quoted(name)).fetchone()[0]
            tables.append({"name": name, "rows": rows, "columns": _columns(connection, name)})
        return {"builtFrom": meta.get("built_from"), "tables": tables}
    finally:
        connection.close()


def rows_job(job, host, request):
    connection = _open(job)
    if connection is None:
        return failure("index-unavailable")
    try:
        table = request.get("table")
        if table not in _tables(connection):
            return {"failed": {"kind": "table", "message": "no such table: " + str(table)[:200]}}
        columns = _columns(connection, table)
        sort = request.get("sort") if request.get("sort") in columns else None
        descending = bool(request.get("desc")) and sort is not None
        try:
            offset = max(0, int(request.get("offset") or 0))
        except (TypeError, ValueError):
            offset = 0
        total = connection.execute("SELECT COUNT(*) FROM " + _quoted(table)).fetchone()[0]
        order = (" ORDER BY " + _quoted(sort) + (" DESC" if descending else " ASC")) if sort else ""
        rows = [[cell(value) for value in row] for row in connection.execute(
            "SELECT * FROM " + _quoted(table) + order + " LIMIT ? OFFSET ?", (ROW_PAGE, offset))]
        rows, cut = _fitted(rows)
        return {"table": table, "columns": columns, "rows": rows, "total": total, "offset": offset,
                "limit": ROW_PAGE, "sort": sort, "desc": descending, "cut": cut}
    finally:
        connection.close()


def _first_word(sql):
    for line in sql.splitlines():
        stripped = line.strip()
        if stripped and not stripped.startswith("--"):
            return stripped.split(None, 1)[0].upper().rstrip(";")
    return ""


def query_job(job, host, request):
    sql = request.get("sql")
    if not isinstance(sql, str) or not sql.strip():
        return {"failed": {"kind": "empty", "message": ""}}
    connection = _open(job)
    if connection is None:
        return failure("index-unavailable")
    denied = []

    def authorize(action, first, second, database, trigger):
        if action in _ALLOWED:
            return sqlite3.SQLITE_OK
        denied.append(action)
        return sqlite3.SQLITE_DENY

    try:
        connection.set_authorizer(authorize)
        try:
            cursor = connection.execute(sql)
            columns = [item[0] for item in cursor.description or []]
            fetched = cursor.fetchmany(QUERY_ROWS + 1)
        except (sqlite3.ProgrammingError, sqlite3.Warning) as error:
            # Python's sqlite3 runs one statement per execute and refuses a second one.
            if "one statement" in str(error):
                return {"failed": {"kind": "multiple", "message": str(error)}}
            return {"failed": {"kind": "sql", "message": str(error)}}
        except sqlite3.DatabaseError as error:
            if denied or "not authorized" in str(error) or "readonly" in str(error) or "query_only" in str(error):
                return {"failed": {"kind": "write", "message": str(error), "statement": _first_word(sql)}}
            return {"failed": {"kind": "sql", "message": str(error)}}
        more = len(fetched) > QUERY_ROWS
        rows = [[cell(value) for value in row] for row in fetched[:QUERY_ROWS]]
        rows, cut = _fitted(rows)
        return {"columns": columns, "rows": rows, "shown": len(rows), "more": more or cut, "cap": QUERY_ROWS}
    finally:
        connection.close()
