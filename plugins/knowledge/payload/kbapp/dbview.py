"""④ 產出知識庫 → 資料庫內容 (1.0.5, 1.0.6): what is inside the staged SQLite index, read-only.

| op | answer |
| --- | --- |
| ``db-tables`` | ``{builtFrom, tables: [{name, rows, columns, helper}]}`` |
| ``db-schema`` (``table``) | ``{table, columns: [{name, type, notnull, default, pk}], sql, indexes: [{name, unique, columns, sql}]}`` |
| ``db-rows`` (``table``, ``sort``, ``desc``, ``offset``) | one page of a table, sorted by one column |
| ``db-query`` (``sql``, ``explain``) | the rows of one read-only statement, at most ``QUERY_ROWS``; ``explain`` answers its
  EXPLAIN QUERY PLAN instead |

The page stages ``.index/index.sqlite``. These are safety limits on the database, not checks of the person's content:
the file is opened read-only (``mode=ro`` URI), ``PRAGMA query_only`` is on, an authorizer allows reading only (no
ATTACH, PRAGMA, writes or schema changes), only one statement runs and a statement stops after ``QUERY_STEPS`` virtual
machine steps (1.0.6). There is no time limit: the page's 取消, or its next query, cancels the job, and OEP stops the
worker. A query that SQLite refuses is answered ``{failed: {kind, message}}`` with
SQLite's own message, which the page shows as plain text.

Every answer fits the worker frame (1.0.6, review B1): the whole answer is measured as the frame measures it (JSON with
non-ASCII escaped, so a CJK character counts 6 bytes) against ``ANSWER_BYTES``. Rows are kept while they fit; a row that
does not fit alone has its long text cut further (marked ``cut``) and, past that, its columns (``columnsCut``).
"""

import json
import re
import sqlite3

from .chain import failure
from .db import connect_readonly

FRAME_BYTES = 192 * 1024  # dispatch.RESULT_BYTES (dispatch imports this module)
ROW_PAGE = 50  # rows of one db-rows page
QUERY_ROWS = 500  # rows a db-query answers at most ("顯示前 N 列")
CELL_CHARS = 2000  # characters of one text cell; longer text is cut and marked
ANSWER_BYTES = FRAME_BYTES - 24 * 1024  # one whole answer, ASCII-escaped JSON, with room for the frame envelope
SHRINK = (500, 120, 40)  # characters a text cell is cut to, in turn, when one row alone does not fit
QUERY_STEPS = 50_000_000  # virtual machine steps of one query (a runaway recursive CTE or cross join stops)
_CHECK_EVERY = 10_000  # steps between progress handler calls

# What the authorizer lets a statement do: read tables and columns, call functions, recurse in a CTE.
_ALLOWED = {sqlite3.SQLITE_SELECT, sqlite3.SQLITE_READ, sqlite3.SQLITE_FUNCTION, getattr(sqlite3, "SQLITE_RECURSIVE", 33)}
_SHADOW = re.compile(r"_(data|idx|content|docsize|config|segments|segdir|stat)$")


def _open(job):
    path = job.repo / ".index" / "index.sqlite"
    if not path.is_file():
        return None
    connection = connect_readonly(path)
    connection.row_factory = None
    connection.execute("PRAGMA query_only = ON")
    return connection


def _all_tables(connection):
    """[(name, helper)]: every table, with the SQLite and full-text helper tables marked."""
    rows = connection.execute("SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name").fetchall()
    virtual = [name for name, sql in rows if (sql or "").upper().startswith("CREATE VIRTUAL TABLE")]
    found = [(name, name.startswith("sqlite_") or any(
        name.startswith(table + "_") and _SHADOW.search(name) for table in virtual)) for name, _ in rows]
    return [("sqlite_schema", True)] + [item for item in found if item[0] != "sqlite_schema"]


def _tables(connection):
    return [name for name, _ in _all_tables(connection)]


def _columns(connection, table):
    if table == "sqlite_schema":
        return ["type", "name", "tbl_name", "rootpage", "sql"]
    return [row[1] for row in connection.execute("SELECT * FROM pragma_table_info(?)", (table,))]


def _quoted(name):
    return '"' + name.replace('"', '""') + '"'


def cell(value, chars=CELL_CHARS):
    """A value as the page shows it: numbers and NULL as they are, text cut at ``chars``, a BLOB by its size."""
    if value is None or isinstance(value, (int, float)):
        if isinstance(value, int) and abs(value) > 2 ** 53:
            return str(value)
        return value
    if isinstance(value, (bytes, bytearray, memoryview)):
        return {"blob": len(value) if not isinstance(value, memoryview) else value.nbytes}
    text = str(value)
    if len(text) > chars:
        return {"text": text[:chars], "cut": len(text)}
    return text


def _shrunk(value, chars):
    """A cell already made by ``cell`` cut to ``chars`` characters."""
    if isinstance(value, dict) and "text" in value:
        return value if len(value["text"]) <= chars else {"text": value["text"][:chars], "cut": value["cut"]}
    if isinstance(value, str) and len(value) > chars:
        return {"text": value[:chars], "cut": len(value)}
    return value


def size(value):
    """Bytes of ``value`` as the worker frame counts them (JSON, non-ASCII escaped)."""
    return len(json.dumps(value, ensure_ascii=True))


def fit_answer(answer, budget=ANSWER_BYTES):
    """``answer`` (with ``columns`` and ``rows``) within ``budget`` bytes. Sets ``cut`` when rows were left out.

    Rows are kept in order while they fit. When even the first row does not fit, its text cells are cut shorter in
    steps (``SHRINK``); when it still does not fit (thousands of columns), columns are left out from the end and
    ``columnsCut`` names how many there were. Always answers ``columns`` and ``rows`` lists."""
    rows = answer["rows"]
    answer = dict(answer, rows=[], cut=False)
    if size(answer) > budget:  # the columns alone are too long
        names = answer["columns"]
        kept = []
        for name in names:
            if size(dict(answer, columns=kept + [name])) > budget // 2:
                break
            kept.append(name)
        answer = dict(answer, columns=kept, columnsCut=len(names))
        rows = [row[:len(kept)] for row in rows]
    left = budget - size(answer)
    for index, row in enumerate(rows):
        need = size(row) + 1
        if need <= left:
            answer["rows"].append(row)
            left -= need
            continue
        if not answer["rows"]:
            for chars in SHRINK:
                row = [_shrunk(value, chars) for value in row]
                if size(row) + 1 <= left:
                    break
            while size(row) + 1 > left and len(row) > 1:
                row = row[:-1]
                answer.setdefault("columnsCut", len(answer["columns"]))
            if size(row) + 1 <= left:
                answer["rows"].append(row)
                answer["columns"] = answer["columns"][:len(row)]
                left -= size(row) + 1
                # Only this shrunk row is answered: the rows after it carry every column and would not line up.
                answer["cut"] = index + 1 < len(rows)
                break
        answer["cut"] = True
        break
    return answer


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
        for name, helper in _all_tables(connection):
            try:
                rows = connection.execute("SELECT COUNT(*) FROM " + _quoted(name)).fetchone()[0]
            except sqlite3.Error:
                rows = None
            tables.append({"name": name, "rows": rows, "columns": _columns(connection, name), "helper": helper})
        return {"builtFrom": meta.get("built_from"), "tables": tables}
    finally:
        connection.close()


def schema_job(job, host, request):
    """結構 (1.0.6): the columns of one table (name, type, not null, default, primary key), its CREATE statement and its
    indexes."""
    connection = _open(job)
    if connection is None:
        return failure("index-unavailable")
    try:
        table = request.get("table")
        if table not in _tables(connection):
            return {"failed": {"kind": "table", "message": "no such table: " + str(table)[:200]}}
        if table == "sqlite_schema":
            columns = [{"name": name, "type": kind, "notnull": False, "default": None, "pk": 0}
                       for name, kind in (("type", "TEXT"), ("name", "TEXT"), ("tbl_name", "TEXT"),
                                          ("rootpage", "INT"), ("sql", "TEXT"))]
            return {"table": table, "columns": columns, "sql": None, "indexes": []}
        columns = [{"name": row[1], "type": row[2], "notnull": bool(row[3]), "default": row[4], "pk": row[5]}
                   for row in connection.execute("SELECT * FROM pragma_table_info(?)", (table,))]
        found = connection.execute("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", (table,)).fetchone()
        indexes = []
        for row in connection.execute("SELECT * FROM pragma_index_list(?)", (table,)):
            name = row[1]
            created = connection.execute("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?",
                                         (name,)).fetchone()
            indexes.append({"name": name, "unique": bool(row[2]), "origin": row[3],
                            "columns": [item[2] for item in connection.execute(
                                "SELECT * FROM pragma_index_info(?)", (name,))],
                            "sql": created[0] if created else None})
        return fit_schema({"table": table, "columns": columns, "sql": found[0] if found else None, "indexes": indexes})
    finally:
        connection.close()


def cut_text(text, budget):
    """The longest start of ``text`` whose JSON (non-ASCII escaped) takes at most ``budget`` bytes."""
    if text is None or size(text) <= budget:
        return text
    low, high = 0, len(text)
    while low < high:
        middle = (low + high + 1) // 2
        if size(text[:middle]) <= budget:
            low = middle
        else:
            high = middle - 1
    return text[:low]


def fit_schema(answer, budget=ANSWER_BYTES):
    """A ``db-schema`` answer within ``budget`` bytes (review 1.0.6 #4): index definitions are dropped from the end,
    then the CREATE statement is cut, then index names and columns go too; each step is marked (``indexesCut`` with how
    many there were, ``sqlCut`` with the statement's length)."""
    if size(answer) <= budget:
        return answer
    answer = dict(answer)
    indexes = list(answer["indexes"])
    if indexes:
        answer["indexesCut"] = len(indexes)  # measured with its mark
        while indexes and size(dict(answer, indexes=indexes)) > budget:
            indexes.pop()
        answer["indexes"] = indexes
    if size(answer) > budget and answer.get("sql"):
        whole = answer["sql"]
        answer["sqlCut"] = len(whole)
        answer["sql"] = ""
        answer["sql"] = cut_text(whole, budget - size(answer) + 2)  # "" counted already
    if size(answer) > budget:  # thousands of columns: keep those that fit
        columns = list(answer["columns"])
        answer["columnsCut"] = len(columns)
        while columns and size(dict(answer, columns=columns)) > budget:
            columns.pop()
        answer["columns"] = columns
    return answer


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
        return fit_answer({"table": table, "columns": columns, "rows": rows, "total": total, "offset": offset,
                           "limit": ROW_PAGE, "sort": sort, "desc": descending})
    finally:
        connection.close()


_COMMENT = re.compile(r"\s+|--[^\n]*(\n|$)|/\*.*?(\*/|$)", re.S)


def _first_word(sql):
    """The first keyword of ``sql`` after white space and ``--`` / ``/* */`` comments (review N10)."""
    position = 0
    while True:
        match = _COMMENT.match(sql, position)
        if not match or match.end() == position:
            break
        position = match.end()
    words = sql[position:].split(None, 1)
    return words[0].upper().split(";")[0].split("(")[0] if words else ""


def query_job(job, host, request):
    sql = request.get("sql")
    if not isinstance(sql, str) or not sql.strip():
        return {"failed": {"kind": "empty", "message": ""}}
    connection = _open(job)
    if connection is None:
        return failure("index-unavailable")
    denied = []
    explain = bool(request.get("explain"))

    def authorize(action, first, second, database, trigger):
        if action in _ALLOWED:
            return sqlite3.SQLITE_OK
        denied.append(action)
        return sqlite3.SQLITE_DENY

    # Review S6: a bounded step budget, so a runaway recursive CTE or cross join stops (a safety limit on the database,
    # like read-only; not a check of the question). No time limit (owner policy): 取消 stops a query sooner.
    steps = [0]

    def progress():
        steps[0] += _CHECK_EVERY
        return 1 if steps[0] >= QUERY_STEPS else 0

    try:
        connection.set_authorizer(authorize)
        connection.set_progress_handler(progress, _CHECK_EVERY)
        try:
            cursor = connection.execute(("EXPLAIN QUERY PLAN " if explain else "") + sql)
            columns = [item[0] for item in cursor.description or []]
            fetched = cursor.fetchmany(QUERY_ROWS + 1)
        except (sqlite3.ProgrammingError, sqlite3.Warning) as error:
            # Python's sqlite3 runs one statement per execute and refuses a second one.
            if "one statement" in str(error):
                return {"failed": {"kind": "multiple", "message": str(error)}}
            return {"failed": {"kind": "sql", "message": str(error)}}
        except sqlite3.OperationalError as error:
            if "interrupted" in str(error):
                return {"failed": {"kind": "slow", "message": str(error)}}
            if denied or "not authorized" in str(error) or "readonly" in str(error) or "query_only" in str(error):
                return {"failed": {"kind": "write", "message": str(error), "statement": _first_word(sql)}}
            return {"failed": {"kind": "sql", "message": str(error)}}
        except sqlite3.DatabaseError as error:
            if denied or "not authorized" in str(error) or "readonly" in str(error) or "query_only" in str(error):
                return {"failed": {"kind": "write", "message": str(error), "statement": _first_word(sql)}}
            return {"failed": {"kind": "sql", "message": str(error)}}
        more = len(fetched) > QUERY_ROWS
        rows = [[cell(value) for value in row] for row in fetched[:QUERY_ROWS]]
        answer = fit_answer({"columns": columns, "rows": rows, "cap": QUERY_ROWS, "explain": explain})
        answer["shown"] = len(answer["rows"])
        answer["more"] = more or answer["cut"]
        return answer
    finally:
        connection.close()
