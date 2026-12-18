"""Knowledge 1.0.5 page jobs: raw-bytes (the two-pane preview of 1 原始資料) and the read-only database viewer of
④ 產出知識庫 → 資料庫內容 (db-tables, db-rows, db-query). Synthetic data only."""

import base64
import json
import sqlite3

import support
from kbapp import dbview, dispatch
from kbapp.db import connect_new
from test_chain import ChainCase


class RawBytesTests(ChainCase):
    def setUp(self):
        super().setUp()
        self.page.run("raw", picks={"p1": {"a.txt": support.RAW_A}})
        self.path = next(p for p in (self.core.repo / "raw").iterdir()).relative_to(self.core.repo).as_posix()

    def read(self, offset=0, path=...):
        _, result = self.page.job({"op": "raw-bytes", "path": self.path if path is ... else path, "offset": offset},
                                  stage=[])
        return result

    def test_ranges_join_to_the_stored_file(self):
        self.core.read_range = 20  # several ranges, as with a large file
        data, offset, ranges = b"", 0, 0
        while offset is not None:
            result = self.read(offset)
            self.assertEqual(result["size"], len(support.RAW_A))
            data += base64.b64decode(result["base64"])
            offset = result["next"]
            ranges += 1
        self.assertEqual(data, support.RAW_A)
        self.assertGreater(ranges, 1)

    def test_one_range_of_a_large_file_fits_the_worker_frame(self):
        big = self.core.repo / "raw" / "big.bin"
        big.write_bytes(bytes(range(256)) * 2048)  # 512 KiB
        self.core.read_range = 131072  # core's repo.read range
        result = self.read(0, "raw/big.bin")
        self.assertLess(len(json.dumps(result)), dispatch.RESULT_BYTES)
        self.assertEqual(result["next"], 131072)

    def test_only_raw_paths_are_read(self):
        for path in ("kb.json", "raw/../kb.json", ".git/config", "raw\\x.txt", "", None):
            self.assertEqual(self.read(0, path)["error"], "run-invalid", path)
        self.assertEqual(self.read(0, "raw/missing.pdf")["error"], "raw-missing")


class DatabaseViewerTests(ChainCase):
    def setUp(self):
        super().setUp()
        self.page.run("raw", picks={"p1": {"a.txt": support.RAW_A, "b.txt": support.RAW_B}})
        self.index = self.core.repo / ".index" / "index.sqlite"

    def op(self, request):
        _, result = self.page.job(request, stage=[".index/index.sqlite"])
        return result

    def test_tables_with_row_counts(self):
        result = self.op({"op": "db-tables"})
        tables = {table["name"]: table for table in result["tables"]}
        self.assertTrue({"cards", "raw", "meta", "tags", "card_tags", "relations", "card_raw"} <= set(tables))
        self.assertEqual(tables["cards"]["rows"], 2)
        self.assertEqual(tables["raw"]["rows"], 2)
        self.assertIn("title", tables["cards"]["columns"])
        self.assertEqual(result["builtFrom"], self.core.head())

    def test_rows_sorted_both_ways_and_paged(self):
        up = self.op({"op": "db-rows", "table": "cards", "sort": "title"})
        down = self.op({"op": "db-rows", "table": "cards", "sort": "title", "desc": True})
        column = up["columns"].index("title")
        titles = [row[column] for row in up["rows"]]
        self.assertEqual(titles, sorted(titles))
        self.assertEqual([row[column] for row in down["rows"]], titles[::-1])
        self.assertEqual((up["total"], up["offset"], up["limit"]), (2, 0, dbview.ROW_PAGE))
        second = self.op({"op": "db-rows", "table": "cards", "sort": "title", "offset": 1})
        self.assertEqual([row[column] for row in second["rows"]], titles[1:])
        # An unknown sort column is ignored, an unknown table is a plain failure.
        self.assertIsNone(self.op({"op": "db-rows", "table": "cards", "sort": "nope; DROP"})["sort"])
        self.assertEqual(self.op({"op": "db-rows", "table": "x\"; DROP TABLE cards; --"})["failed"]["kind"], "table")

    def test_read_only_query(self):
        result = self.op({"op": "db-query", "sql": "SELECT id, title FROM cards ORDER BY id"})
        self.assertEqual(result["columns"], ["id", "title"])
        self.assertEqual(len(result["rows"]), 2)
        self.assertFalse(result["more"])
        joined = self.op({"op": "db-query", "sql": "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n "
                                                   "WHERE x < 3) SELECT COUNT(*) AS c, upper('a') FROM n"})
        self.assertEqual(joined["rows"], [[3, "A"]])

    def test_writes_attach_pragma_and_several_statements_are_refused(self):
        before = self.index.read_bytes()
        for sql in ("DELETE FROM cards", "UPDATE cards SET title = 'x'", "INSERT INTO meta VALUES ('a', 'b')",
                    "DROP TABLE cards", "CREATE TABLE x (a)", "ATTACH DATABASE 'other.db' AS other",
                    "PRAGMA query_only = OFF", "PRAGMA writable_schema = ON", "VACUUM"):
            failed = self.op({"op": "db-query", "sql": sql})["failed"]
            self.assertIn(failed["kind"], ("write", "sql"), sql)
            self.assertTrue(failed["message"], sql)
        failed = self.op({"op": "db-query", "sql": "SELECT 1; DELETE FROM cards"})["failed"]
        self.assertEqual(failed["kind"], "multiple")
        self.assertEqual(self.op({"op": "db-query", "sql": "DELETE FROM cards"})["failed"]["statement"], "DELETE")
        self.assertEqual(self.index.read_bytes(), before)
        self.assertEqual(self.op({"op": "db-query", "sql": "SELECT COUNT(*) FROM cards"})["rows"], [[2]])

    def test_sql_errors_and_empty_query_are_plain(self):
        failed = self.op({"op": "db-query", "sql": "SELECT * FROM nowhere"})["failed"]
        self.assertEqual(failed["kind"], "sql")
        self.assertIn("nowhere", failed["message"])
        self.assertEqual(self.op({"op": "db-query", "sql": "  "})["failed"]["kind"], "empty")
        # A typo is a syntax error, never called a write (the page says 查詢沒有成功, not 會改動資料).
        typo = self.op({"op": "db-query", "sql": "SELEC title FROM cards"})["failed"]
        self.assertEqual(typo["kind"], "sql")
        self.assertIn("syntax error", typo["message"])

    def test_missing_index_is_index_unavailable(self):
        self.index.unlink()
        self.assertEqual(self.op({"op": "db-tables"})["error"], "index-unavailable")
        self.assertEqual(self.op({"op": "db-query", "sql": "SELECT 1"})["error"], "index-unavailable")


class CappedAnswerTests(support.TempDir):
    """Row and size caps on a synthetic index (no Git needed)."""

    def setUp(self):
        super().setUp()
        from kbapp.jobdir import Job
        self.job = Job(self.tmp / "job")
        path = self.job.repo / ".index" / "index.sqlite"
        connection = connect_new(path)
        connection.execute("CREATE TABLE notes (n INTEGER, body TEXT, data BLOB)")
        connection.executemany("INSERT INTO notes VALUES (?, ?, ?)",
                               [(i, "note " + str(i) + " " + "x" * 3000 if i == 7 else "note " + str(i), b"\x00\x01")
                                for i in range(dbview.QUERY_ROWS + 20)])
        connection.commit()
        connection.close()

    def test_query_rows_are_capped(self):
        result = dbview.query_job(self.job, None, {"sql": "SELECT n FROM notes"})
        self.assertEqual((result["shown"], result["more"], result["cap"]), (dbview.QUERY_ROWS, True, dbview.QUERY_ROWS))

    def test_long_text_and_blobs_are_shown_as_text(self):
        result = dbview.rows_job(self.job, None, {"table": "notes", "sort": "n"})
        long_cell = result["rows"][7][1]
        self.assertEqual((len(long_cell["text"]), long_cell["cut"]), (dbview.CELL_CHARS, len("note 7 ") + 3000))
        self.assertEqual(result["rows"][0][2], {"blob": 2})

    def test_answers_stay_inside_the_worker_frame(self):
        connection = sqlite3.connect(str(self.job.repo / ".index" / "index.sqlite"))
        connection.execute("UPDATE notes SET body = ?", ("y" * 1900,))
        connection.commit()
        connection.close()
        result = dbview.query_job(self.job, None, {"sql": "SELECT body FROM notes"})
        self.assertTrue(result["more"])
        self.assertLess(len(json.dumps(result)), dispatch.RESULT_BYTES)
