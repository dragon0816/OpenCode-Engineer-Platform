"""Knowledge 1.0.6: the fixes of the 1.0.5 review (B1, S6, N10 and the BLOB size) and the database viewer's new jobs
(db-schema, EXPLAIN QUERY PLAN, helper tables), the CJK size of list answers, and the question set bundled with a browse.
Synthetic data only."""

import json
import sqlite3

import support
from kbapp import dbview, dispatch, pageops
from kbapp.db import connect_new
from kbapp.jobdir import Job
from test_chain import ChainCase

CJK = "測試資料內容"  # six characters, 36 bytes in the frame's ASCII-escaped JSON


def frame_size(result):
    """Bytes of a result as dispatch._fit measures it."""
    return len(json.dumps(result, ensure_ascii=True))


class IndexCase(support.TempDir):
    """A synthetic index (no Git needed)."""

    def build(self, script, rows=()):
        self.job = Job(self.tmp / "job")
        path = self.job.repo / ".index" / "index.sqlite"
        connection = connect_new(path)
        connection.executescript(script)
        for sql, values in rows:
            connection.executemany(sql, values)
        connection.commit()
        connection.close()

    def fitted(self, op, request):
        """The answer of ``op`` as the page receives it (after dispatch._fit)."""
        result = dict(dispatch.OPERATIONS[op](self.job, None, request))
        return dispatch._fit(self.job, result)


class FrameFitTests(IndexCase):
    """B1: an answer is measured whole, as the frame measures it, and keeps its columns and rows."""

    def test_cjk_rows_keep_columns_and_rows_inside_the_frame(self):
        self.build("CREATE TABLE notes (n INTEGER, body TEXT);",
                   [("INSERT INTO notes VALUES (?, ?)", [(i, CJK * 300) for i in range(50)])])  # 1800 chars a row
        for op, request in (("db-rows", {"table": "notes"}), ("db-query", {"sql": "SELECT * FROM notes"})):
            result = self.fitted(op, request)
            self.assertIsInstance(result.get("columns"), list, op)
            self.assertIsInstance(result.get("rows"), list, op)
            self.assertNotIn("details", result, op)
            self.assertLessEqual(frame_size(result), dispatch.RESULT_BYTES, op)
            self.assertTrue(result["rows"], op)
            self.assertLess(len(result["rows"]), 50, op)
            self.assertTrue(result["cut"], op)
        self.assertTrue(self.fitted("db-query", {"sql": "SELECT * FROM notes"})["more"])

    def test_one_row_too_large_alone_has_its_text_cut_further(self):
        columns = ", ".join(f"c{i} TEXT" for i in range(40))
        self.build(f"CREATE TABLE wide ({columns});",
                   [(f"INSERT INTO wide VALUES ({', '.join('?' * 40)})", [tuple(CJK * 330 for _ in range(40))])])
        result = self.fitted("db-rows", {"table": "wide"})
        self.assertLessEqual(frame_size(result), dispatch.RESULT_BYTES)
        self.assertEqual(len(result["rows"]), 1)
        first = result["rows"][0][0]
        self.assertLess(len(first["text"]), dbview.CELL_CHARS)
        self.assertEqual(first["cut"], len(CJK) * 330)
        self.assertEqual(len(result["columns"]), 40)

    def test_columns_are_cut_when_even_short_cells_do_not_fit(self):
        count = 1200
        columns = ", ".join(f"{CJK}{i} TEXT" for i in range(count))
        self.build(f"CREATE TABLE many ({columns});",
                   [(f"INSERT INTO many VALUES ({', '.join('?' * count)})", [tuple(CJK * 40 for _ in range(count))])])
        result = self.fitted("db-rows", {"table": "many"})
        self.assertLessEqual(frame_size(result), dispatch.RESULT_BYTES)
        self.assertEqual(result["columnsCut"], count)
        self.assertLess(len(result["columns"]), count)
        self.assertEqual(len(result["rows"][0]), len(result["columns"]))

    def test_fit_answer_always_keeps_lists(self):
        answer = dbview.fit_answer({"columns": ["a"], "rows": [["x" * 10]]}, budget=10)
        self.assertEqual((answer["columns"], answer["rows"], answer["cut"]), ([], [], True))


class QueryLimitTests(IndexCase):
    def setUp(self):
        super().setUp()
        self.build("CREATE TABLE notes (n INTEGER, body TEXT, data BLOB);",
                   [("INSERT INTO notes VALUES (?, ?, ?)", [(i, "note", b"\x00" * 5) for i in range(200)])])

    def query(self, sql, **extra):
        return dbview.query_job(self.job, None, dict(sql=sql, **extra))

    def test_a_runaway_query_stops_with_a_plain_reason(self):
        """S6: a recursive CTE without an end and a large cross join stop at the step budget."""
        old = dbview.QUERY_STEPS
        dbview.QUERY_STEPS = 2_000_000
        try:
            endless = self.query("WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n) SELECT COUNT(*) FROM n")
            self.assertEqual(endless["failed"]["kind"], "slow")
            cross = self.query("SELECT COUNT(*) FROM notes a, notes b, notes c, notes d")
            self.assertEqual(cross["failed"]["kind"], "slow")
        finally:
            dbview.QUERY_STEPS = old
        # A bounded query still runs.
        self.assertEqual(self.query("SELECT COUNT(*) FROM notes a, notes b")["rows"], [[40000]])

    def test_blob_size_is_its_length(self):
        self.assertEqual(dbview.cell(memoryview(b"abcd")), {"blob": 4})
        self.assertEqual(dbview.cell(b"\x00" * 7), {"blob": 7})
        self.assertEqual(self.query("SELECT data FROM notes LIMIT 1")["rows"], [[{"blob": 5}]])

    def test_first_word_skips_comments(self):
        """N10: the refused statement is named after leading comments."""
        self.assertEqual(dbview._first_word("/* note */ -- line\n  delete from notes"), "DELETE")
        self.assertEqual(dbview._first_word("-- a\n/* b\n c */\nINSERT INTO notes VALUES (1, 'a', NULL)"), "INSERT")
        self.assertEqual(dbview._first_word("/* only a comment"), "")
        refused = self.query("/* tidy */ DELETE FROM notes")["failed"]
        self.assertEqual((refused["kind"], refused["statement"]), ("write", "DELETE"))

    def test_explain_query_plan(self):
        result = self.query("SELECT * FROM notes WHERE n = 3", explain=True)
        self.assertTrue(result["explain"])
        self.assertIn("detail", result["columns"])
        self.assertTrue(any("notes" in str(row[-1]) for row in result["rows"]))
        self.assertEqual(self.query("DELETE FROM notes", explain=True)["failed"]["kind"], "write")


class SchemaTests(IndexCase):
    def setUp(self):
        super().setUp()
        self.build("CREATE TABLE cards (id TEXT PRIMARY KEY, title TEXT NOT NULL, score INTEGER DEFAULT 3);"
                   "CREATE INDEX cards_title ON cards (title);"
                   "CREATE VIRTUAL TABLE notes_fts USING fts5(body);")

    def test_structure_of_a_table(self):
        result = dbview.schema_job(self.job, None, {"table": "cards"})
        self.assertEqual([(c["name"], c["type"], c["notnull"], c["default"], c["pk"]) for c in result["columns"]],
                         [("id", "TEXT", False, None, 1), ("title", "TEXT", True, None, 0), ("score", "INTEGER", False, "3", 0)])
        self.assertTrue(result["sql"].startswith("CREATE TABLE cards"))
        named = {item["name"]: item for item in result["indexes"]}
        self.assertEqual(named["cards_title"]["columns"], ["title"])
        self.assertIn("CREATE INDEX cards_title", named["cards_title"]["sql"])
        self.assertEqual(dbview.schema_job(self.job, None, {"table": "nowhere"})["failed"]["kind"], "table")

    def test_helper_tables_are_marked(self):
        tables = {item["name"]: item["helper"] for item in dbview.tables_job(self.job, None, {})["tables"]}
        self.assertFalse(tables["cards"])
        self.assertFalse(tables["notes_fts"])
        self.assertTrue(tables["sqlite_schema"])
        self.assertTrue(tables["notes_fts_data"])
        self.assertTrue(tables["notes_fts_config"])
        rows = dbview.rows_job(self.job, None, {"table": "sqlite_schema"})
        self.assertEqual(rows["columns"], ["type", "name", "tbl_name", "rootpage", "sql"])
        self.assertTrue(rows["rows"])


class ListSizeTests(ChainCase):
    """B1 for the other list answers: raw-list, card-list and raw-text stay inside the frame with CJK text."""

    def test_raw_text_window_fits_with_cjk_text(self):
        self.page.run("raw", picks={"p1": {"a.txt": support.RAW_A}})
        sha = next(path.stem for path in (self.core.repo / ".index" / "text").iterdir())
        (self.core.repo / ".index" / "text" / (sha + ".txt")).write_text(CJK * 10000, encoding="utf-8")
        _, result = self.page.job({"op": "raw-text", "sha256": sha, "quotes": []}, stage=[".index/text/"])
        self.assertLessEqual(frame_size(result), dispatch.RESULT_BYTES)
        self.assertTrue(result["text"])
        self.assertEqual(result["length"], len(CJK) * 10000)

    def test_list_pages_are_cut_by_size(self):
        rows = [{"id": f"c{i}", "title": CJK * 120} for i in range(300)]
        shown, following = pageops._page(rows, {})
        self.assertLess(len(shown), 300)
        self.assertLessEqual(frame_size({"cards": shown}), pageops.LIST_BYTES + 1024)
        self.assertEqual(following, str(len(shown)))
        rest, _ = pageops._page(rows, {"cursor": following})
        self.assertEqual(rest[0]["id"], f"c{len(shown)}")


class BrowseBundleTests(ChainCase):
    """Item 7: the first page of the question set comes with a browse, so opening 測試 needs no job of its own."""

    def test_browse_carries_the_question_set(self):
        self.page.run("raw", picks={"p1": {"a.txt": support.RAW_A}})
        questions = [{"id": f"q-{i}", "query": f"Synthetic question {i}?", "answer": None, "class": "answerable",
                      "evidence": []} for i in range(3)]
        _, saved = self.page.job({"op": "questions-save", "expectedHead": self.core.head(),
                                  "changes": [{"put": item} for item in questions]},
                                 stage=["questions.json", ".index/index.sqlite", ".index/summary.json"])
        self.assertTrue(saved["changed"])
        _, result = self.page.job({"op": "browse", "questions": True},
                                  stage=[".index/index.sqlite", ".index/summary.json", "questions.json"])
        self.assertEqual([item["id"] for item in result["questionSet"]["questions"]], ["q-0", "q-1", "q-2"])
        self.assertEqual((result["questionSet"]["total"], result["questionSet"]["next"]), (3, None))
        _, plain = self.page.job({"op": "browse"}, stage=[".index/index.sqlite", ".index/summary.json"])
        self.assertNotIn("questionSet", plain)


if __name__ == "__main__":
    import unittest
    unittest.main()
