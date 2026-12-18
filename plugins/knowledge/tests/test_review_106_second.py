"""Knowledge 1.0.6, second review: fit_answer stops after a shrunk first row (#2), the card answer fits the frame (#3),
db-schema is cut by measured size (#4) and a query has no time limit, only its step budget (#5). Synthetic data only."""

import json
import unittest

import support  # noqa: F401  (puts payload/ on the path)
from kbapp import dbview, dispatch, pageops
from test_review_106 import CJK, IndexCase, frame_size


class FitAnswerRowsTests(unittest.TestCase):
    """#2: once the first row had to be shrunk or trimmed, no later row (with every column) is added after it."""

    def test_rows_after_a_trimmed_first_row_are_left_out(self):
        columns = ["c%d" % i for i in range(30)]
        big = [CJK * 400 for _ in columns]  # every cell long: the first row only fits with fewer columns
        small = ["x" for _ in columns]
        answer = dbview.fit_answer({"columns": columns, "rows": [big, small, small]}, budget=5000)
        self.assertEqual(len(answer["rows"]), 1)
        self.assertLess(len(answer["columns"]), len(columns))
        self.assertEqual(len(answer["rows"][0]), len(answer["columns"]))
        self.assertEqual(answer["columnsCut"], len(columns))
        self.assertTrue(answer["cut"])
        self.assertLessEqual(frame_size(answer), 5000)

    def test_rows_after_a_shrunk_first_row_are_left_out_and_cut_is_true(self):
        columns = ["a", "b"]
        long_row = [CJK * 400, CJK * 400]
        answer = dbview.fit_answer({"columns": columns, "rows": [long_row, ["x", "y"], ["x", "y"]]}, budget=8000)
        self.assertEqual(len(answer["rows"]), 1)
        self.assertEqual(answer["columns"], columns)
        self.assertIn("cut", answer["rows"][0][0])
        self.assertTrue(answer["cut"])

    def test_a_single_shrunk_row_is_not_reported_cut(self):
        answer = dbview.fit_answer({"columns": ["a"], "rows": [[CJK * 400]]}, budget=8000)
        self.assertEqual(len(answer["rows"]), 1)
        self.assertFalse(answer["cut"])


class ColumnsCutTests(unittest.TestCase):
    """Re-check: trimming the first row keeps the column count an earlier cut recorded."""

    def test_an_earlier_columns_cut_is_kept(self):
        names = ["c%05d" % i for i in range(5000)]  # the names alone are too long for the budget
        row = [10 ** 15 + i for i in range(5000)]  # numbers cannot be shortened: the row is trimmed too
        answer = dbview.fit_answer({"columns": names, "rows": [row]}, budget=30000)
        self.assertEqual(answer["columnsCut"], 5000)
        self.assertLess(len(answer["columns"]), 1500)
        self.assertEqual(len(answer["rows"][0]), len(answer["columns"]))


class CardSizeTests(unittest.TestCase):
    """#3: a card with long CJK sections is answered within the frame, cut and marked, with its file named."""

    def card(self, bodies, tags=None):
        return {"id": "probe-card", "title": "探針卡片", "origin": "skill", "tags": tags or {"kind": ["note"]},
                "relations": [], "raw": [], "header": {"title": "探針卡片", "notes": CJK * 2000},
                "sections": [{"name": name, "body": body} for name, body in bodies]}

    def test_a_card_that_fits_is_answered_as_it_is(self):
        card = self.card([("Summary", "short")])
        self.assertEqual(pageops.fit_card(card), card)

    def test_long_sections_are_cut_and_marked(self):
        bodies = [("Summary", CJK * 3000), ("Details", CJK * 3000), ("Evidence", "> 引文 [raw 1]")]
        card = pageops.fit_card(self.card(bodies))
        self.assertLessEqual(frame_size(card), dbview.ANSWER_BYTES)
        self.assertEqual(card["header"], {})
        self.assertEqual(card["file"], "cards/probe-card.md")
        self.assertEqual(card["cut"], sum(len(body) for _, body in bodies))
        self.assertEqual([section["name"] for section in card["sections"]], ["Summary", "Details", "Evidence"])
        self.assertEqual(card["sections"][0]["body"], CJK * 3000)  # the first section fits whole
        self.assertTrue(CJK.startswith(card["sections"][1]["body"][:6]) or not card["sections"][1]["body"])
        self.assertLess(len(card["sections"][1]["body"]), len(CJK) * 3000)
        self.assertGreater(frame_size(card), dbview.ANSWER_BYTES - 64)  # the room is used, not wasted
        # Through the worker's own frame limit: nothing is stripped there.
        result = dispatch._fit(None, card)
        self.assertNotIn("details", result)

    def test_only_the_header_is_dropped_when_that_is_enough(self):
        card = pageops.fit_card(self.card([("Summary", CJK * 3000)]))  # with the header (72 KB) it does not fit
        self.assertEqual(card["header"], {})
        self.assertEqual(card["sections"][0]["body"], CJK * 3000)
        # Re-check: nothing the page shows was cut, so no 「只顯示前面一部分」 notice.
        self.assertNotIn("cut", card)
        self.assertNotIn("file", card)

    def test_a_card_whose_tags_alone_are_too_large_is_stripped(self):
        tags = {"kind%d" % i: [CJK * 100] for i in range(400)}
        card = pageops.fit_card(self.card([("Summary", "x")], tags=tags))
        self.assertTrue(card["stripped"])
        self.assertEqual((card["id"], card["title"], card["file"]), ("probe-card", "探針卡片", "cards/probe-card.md"))
        self.assertNotIn("sections", card)
        self.assertLessEqual(frame_size(card), dbview.ANSWER_BYTES)


class SchemaSizeTests(IndexCase):
    """#4: db-schema is cut step by step until the measured answer fits, with CJK names and statements."""

    def test_a_long_cjk_schema_fits_and_is_marked(self):
        # 300 columns whose CHECK text (only in the CREATE statement) makes it far too long, and 500 indexes.
        columns = ", ".join(f'"{CJK}{i}" TEXT CHECK ("{CJK}{i}" != \'{CJK * 20}\')' for i in range(300))
        indexes = "".join(f'CREATE INDEX "{CJK}索引{i}" ON wide ("{CJK}{i % 299}", "{CJK}{i % 299 + 1}");'
                          for i in range(500))
        self.build(f"CREATE TABLE wide ({columns});" + indexes)
        answer = dbview.schema_job(self.job, None, {"table": "wide"})
        self.assertLessEqual(frame_size(answer), dbview.ANSWER_BYTES)
        self.assertEqual(answer["indexesCut"], 500)
        self.assertLess(len(answer["indexes"]), 500)
        self.assertTrue(answer["sql"].startswith("CREATE TABLE wide"))
        self.assertIn("sqlCut", answer)
        self.assertLess(len(answer["sql"]), answer["sqlCut"])
        self.assertNotIn("details", dispatch._fit(self.job, dict(answer)))

    def test_fit_schema_steps(self):
        base = {"table": "t", "columns": [{"name": CJK, "type": "TEXT", "notnull": False, "default": None, "pk": 0}],
                "sql": "CREATE TABLE t (" + CJK * 50 + ")", "indexes": [{"name": CJK * 10, "sql": CJK * 10}] * 5}
        self.assertEqual(dbview.fit_schema(base, budget=10 ** 6), base)
        no_indexes = dbview.fit_schema(base, budget=frame_size(dict(base, indexes=[], indexesCut=5)))
        self.assertEqual((no_indexes["indexes"], no_indexes["indexesCut"]), ([], 5))
        self.assertEqual(no_indexes["sql"], base["sql"])
        room = frame_size(dict(base, indexes=[], indexesCut=5, sql="", sqlCut=len(base["sql"]))) + 100
        short = dbview.fit_schema(base, budget=room)
        self.assertLessEqual(frame_size(short), room)
        self.assertTrue(base["sql"].startswith(short["sql"]) and short["sql"])
        self.assertEqual(short["sqlCut"], len(base["sql"]))


class NoTimeLimitTests(IndexCase):
    """#5: the query has a step budget and no wall-clock limit."""

    def test_no_time_limit_only_steps(self):
        self.assertFalse(hasattr(dbview, "QUERY_SECONDS"))
        self.assertFalse(hasattr(dbview, "_Stopped"))
        self.build("CREATE TABLE notes (n INTEGER);", [("INSERT INTO notes VALUES (?)", [(i,) for i in range(100)])])
        real = dbview.QUERY_STEPS
        dbview.QUERY_STEPS = 10 ** 12
        try:
            # A slow clock cannot stop it: only steps count (time is not consulted at all).
            self.assertEqual(dbview.query_job(self.job, None, {"sql": "SELECT COUNT(*) FROM notes a, notes b"})["rows"],
                             [[10000]])
        finally:
            dbview.QUERY_STEPS = real


if __name__ == "__main__":
    unittest.main()
