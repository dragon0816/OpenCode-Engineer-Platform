import base64
import hashlib
import json
import sqlite3
import unittest
from pathlib import Path
from unittest import mock

import support
from fakecore import FakeCore
from kbapp import db, dispatch, index, tools
from kbapp.place import init, place

RAW_C = ("合成說明書：虛構的 Z300 測試儀。\n\n" + "校正週期為十八個月，介面為前面板。" * 40 + "\nEnd.\n").encode("utf-8")
SHA_C = hashlib.sha256(RAW_C).hexdigest()


def card(card_id, title, sha=support.SHA_A, product="X100", topic="calibration", relations=""):
    return support.card_text(card_id=card_id, title=title, sha=sha, relations=relations,
                             tags=f"  product: [{product}]\n  topic: [{topic}]\n")


def related(kind, target):
    return f"  - type: {kind}\n    card: {target}\n"


@unittest.skipUnless(support.git_available(), "Git is needed for the fake repository")
class IndexCase(support.TempDir):
    """A KB with three cards and three raw files, committed through place()."""

    def setUp(self):
        super().setUp()
        self.core = FakeCore(self.tmp)
        job = self.core.job(stage=(), picks={"skill": {"SKILL.md": support.SKILL}})
        result = init(job, self.core.host(), {"run": "init-1", "skill": "skill", "id": "example-kb",
                                               "title": "Example instruments", "about": "Synthetic",
                                               "head": None, "created": "2026-12-17T00:00:00Z"})
        self.assertTrue(result["index"]["ok"], result)
        cards = {
            "x100-calibration.md": card("x100-calibration", "X100 calibration interval",
                                        relations=related("see-also", "x200-interface")),
            "x200-interface.md": card("x200-interface", "X200 front panel interface", sha=support.SHA_B,
                                      product="X200", topic="interface",
                                      relations=related("see-also", "x100-calibration")),
            "z300-calibration.md": card("z300-calibration", "Z300 校正週期", sha=SHA_C, product="Z300",
                                        relations=related("part-of", "x100-calibration")
                                        + related("replaces", "missing-card")),
        }
        raw = {"a.txt": support.RAW_A, "b.txt": support.RAW_B, "c.txt": RAW_C}
        job = self.core.job(picks={"p1": dict(cards, **raw)})
        self.placed = place(job, self.core.host(), {"run": "run-1", "kind": "import", "path": "import",
                                                    "picks": ["p1"], "head": self.core.head()})
        self.assertTrue(self.placed["committed"], self.placed)

    def db(self):
        connection = sqlite3.connect(str(self.core.repo / ".index" / "index.sqlite"))
        connection.row_factory = sqlite3.Row
        self.addCleanup(connection.close)
        return connection

    def summary(self):
        return json.loads((self.core.repo / ".index" / "summary.json").read_text(encoding="utf-8"))

    def rebuild(self):
        job = self.core.job()
        return dispatch.handle({"op": "rebuild", "head": self.core.head()}, job, self.core.host())

    def tool(self, name, args=None, head="current", stage=(".index/index.sqlite",), **extra):
        job = self.core.job(stage=stage)
        request = dict({"format": "oep.app.tool/v1", "tool": name, "args": args or {}, "repository": "example-kb",
                        "head": self.core.head() if head == "current" else head}, **extra)
        return dispatch.handle(request, job, self.core.host())


class IndexBuildTests(IndexCase):
    def test_place_builds_the_index_for_the_new_commit(self):
        self.assertEqual(self.placed["index"], {"ok": True, "builtFrom": self.core.head(), "cards": 3, "skipped": []})
        meta = dict(self.db().execute("SELECT key, value FROM meta").fetchall())
        self.assertEqual(meta["built_from"], self.core.head())
        self.assertEqual(meta["format"], "oep.kb-index/1")
        # The index is not committed: .gitignore keeps .index/ out of Git.
        self.assertFalse([path for path in self.core.tracked() if path.startswith(".index/")])
        self.assertEqual(self.core.dirty(), [])

    def test_tables_are_strict_and_vocabulary_value_defaults_to_empty(self):
        connection = self.db()
        for row in connection.execute("SELECT name, sql FROM sqlite_master WHERE type = 'table'"):
            self.assertTrue(row["sql"].rstrip().endswith("STRICT"), row["name"])
        with self.assertRaises(sqlite3.Error):
            connection.execute("INSERT INTO raw VALUES ('raw/x', 'abc', 'not a number', 'text/plain', NULL)")
        connection.execute("INSERT INTO vocabulary (kind, name) VALUES ('tag', 'extra')")
        self.assertEqual(connection.execute("SELECT value FROM vocabulary WHERE name = 'extra'").fetchone()[0], "")
        with self.assertRaises(sqlite3.IntegrityError):
            connection.execute("INSERT INTO vocabulary (kind, name, value) VALUES ('tag', 'extra', NULL)")

    def test_rows(self):
        connection = self.db()
        self.assertEqual([row[0] for row in connection.execute("SELECT id FROM cards ORDER BY id")],
                         ["x100-calibration", "x200-interface", "z300-calibration"])
        vocabulary = connection.execute("SELECT kind, name, value FROM vocabulary ORDER BY kind, name, value").fetchall()
        self.assertIn(("tag", "topic", ""), [tuple(row) for row in vocabulary])
        self.assertIn(("tag", "topic", "safety"), [tuple(row) for row in vocabulary])
        self.assertIn(("section", "Procedure", ""), [tuple(row) for row in vocabulary])
        relations = {tuple(row) for row in connection.execute("SELECT from_id, type, to_id, resolved FROM relations")}
        self.assertIn(("z300-calibration", "replaces", "missing-card", 0), relations)
        self.assertIn(("z300-calibration", "part-of", "x100-calibration", 1), relations)
        sections = [row[0] for row in connection.execute(
            "SELECT name FROM sections WHERE card_id = 'x100-calibration' ORDER BY ord")]
        self.assertEqual(sections, ["Summary", "Evidence", "Specifications"])
        summary = connection.execute("SELECT summary FROM cards WHERE id = 'x100-calibration'").fetchone()[0]
        self.assertEqual(summary, "The X100 is calibrated every 18 months.")
        raw = connection.execute("SELECT path, text_chars FROM card_raw JOIN raw ON raw.path = card_raw.raw_path "
                                 "WHERE card_id = 'z300-calibration'").fetchone()
        self.assertTrue(raw["path"].startswith("raw/" + SHA_C[:12]))
        self.assertIsNone(raw["text_chars"])  # no rendition yet: path ② import without conversion

    def test_summary_counts(self):
        summary = self.summary()
        self.assertEqual(summary["format"], "oep.kb-summary/1")
        self.assertEqual((summary["id"], summary["cards"], summary["raw"]), ("example-kb", 3, 3))
        self.assertEqual(summary["built_from"], self.core.head())
        topic = next(tag for tag in summary["tags"] if tag["name"] == "topic")
        self.assertEqual(topic["cards"], 3)
        self.assertEqual({item["value"]: item["cards"] for item in topic["values"]},
                         {"calibration": 2, "interface": 1, "safety": 0, "specifications": 0})
        product = next(tag for tag in summary["tags"] if tag["name"] == "product")
        self.assertNotIn("values", product)
        self.assertEqual({item["type"]: item["cards"] for item in summary["relations"]},
                         {"part-of": 1, "replaces": 1, "see-also": 2})
        self.assertEqual({item["name"]: item["cards"] for item in summary["sections"]},
                         {"Specifications": 3, "Procedure": 0})

    def test_card_that_no_longer_parses_is_skipped_not_fatal(self):
        cards = {"good": support.card_text(card_id="good").encode("utf-8"), "broken": b"---\nid: other\n---\n"}
        skill = __import__("kbapp.skill", fromlist=["parse_skill"]).parse_skill(support.SKILL.encode("utf-8"))
        summary = index.build(self.tmp / "x" / "index.sqlite", cards, {}, {}, skill, {"id": "k"}, "h")
        self.assertEqual((summary["cards"], summary["skipped"]), (1, ["broken"]))

    def test_index_status_detects_a_stale_index(self):
        job = self.core.job()
        status = dispatch.handle({"op": "index-status", "head": self.core.head()}, job, self.core.host())
        self.assertEqual((status["built"], status["stale"]), (True, False))
        status = dispatch.handle({"op": "index-status", "head": "f" * 40}, self.core.job(), self.core.host())
        self.assertTrue(status["stale"])
        status = dispatch.handle({"op": "index-status", "head": "f" * 40}, self.core.job(stage=()), self.core.host())
        self.assertEqual((status["built"], status["stale"]), (False, True))

    def test_rebuild_converts_missing_renditions_and_reindexes(self):
        result = self.rebuild()
        self.assertTrue(result["ok"], result)
        self.assertEqual(len(result["converted"]), 3)
        self.assertTrue(result["index"]["ok"], result)
        self.assertEqual((self.core.repo / ".index" / "text" / (SHA_C + ".txt")).read_bytes().decode("utf-8"),
                         RAW_C.decode("utf-8"))
        chars = self.db().execute("SELECT text_chars FROM raw WHERE sha256 = ?", (SHA_C,)).fetchone()[0]
        self.assertEqual(chars, len(RAW_C.decode("utf-8").rstrip("\n")))
        # A second rebuild converts nothing: the index already knows the renditions.
        again = self.rebuild()
        self.assertEqual((again["converted"], len(again["existing"])), ([], 3))
        self.assertEqual(self.db().execute("SELECT COUNT(*) FROM raw WHERE text_chars IS NULL").fetchone()[0], 0)


class SqliteUriTests(unittest.TestCase):
    def test_uri_never_carries_the_long_path_prefix(self):
        uri = db.readonly_uri("\\\\?\\C:\\jobs\\1\\in\\repo\\.index\\index.sqlite")
        self.assertTrue(uri.endswith("?mode=ro&immutable=1"))
        body = uri[len("file:"):uri.index("?mode")]
        self.assertNotIn("?", body)
        self.assertNotIn("%3F", body.upper())
        self.assertIn("C:", body.replace("%3A", ":"))

    def test_unc_long_path_becomes_a_unc_path(self):
        self.assertEqual(str(db.plain_path("\\\\?\\UNC\\share-host\\kb\\index.sqlite")),
                         "\\\\share-host\\kb\\index.sqlite")


class FindTests(IndexCase):
    def test_find_all_and_by_tags(self):
        answer = self.tool("oep_kb_find")
        self.assertEqual([item["id"] for item in answer["cards"]],
                         ["x100-calibration", "x200-interface", "z300-calibration"])
        self.assertNotIn("next", answer)
        self.assertNotIn("index", answer)
        self.assertEqual(answer["cards"][0]["tags"], {"product": ["X100"], "topic": ["calibration"]})
        answer = self.tool("oep_kb_find", {"tags": {"topic": ["calibration"]}})
        self.assertEqual([item["id"] for item in answer["cards"]], ["x100-calibration", "z300-calibration"])
        answer = self.tool("oep_kb_find", {"tags": {"topic": "calibration", "product": ["Z300", "X200"]}})
        self.assertEqual([item["id"] for item in answer["cards"]], ["z300-calibration"])
        answer = self.tool("oep_kb_find", {"tags": {"product": []}})
        self.assertEqual(len(answer["cards"]), 3)

    def test_find_by_title_words_is_case_insensitive(self):
        answer = self.tool("oep_kb_find", {"title": "front PANEL"})
        self.assertEqual([item["id"] for item in answer["cards"]], ["x200-interface"])
        answer = self.tool("oep_kb_find", {"title": "校正"})
        self.assertEqual([item["id"] for item in answer["cards"]], ["z300-calibration"])

    def test_find_related_with_direction(self):
        answer = self.tool("oep_kb_find", {"related": {"card": "x100-calibration"}})
        found = {item["id"]: item["direction"] for item in answer["cards"]}
        self.assertEqual(found, {"x200-interface": "both", "z300-calibration": "out"})
        answer = self.tool("oep_kb_find", {"related": {"card": "x100-calibration", "type": "part-of"}})
        self.assertEqual([item["id"] for item in answer["cards"]], ["z300-calibration"])

    def test_paging_returns_every_card_once(self):
        with mock.patch.object(tools, "PAGE_BYTES", 520):
            seen = []
            cursor = None
            pages = 0
            while True:
                answer = self.tool("oep_kb_find", {"cursor": cursor} if cursor else {})
                self.assertLessEqual(tools.size(answer), 520)
                seen += [item["id"] for item in answer["cards"]]
                pages += 1
                cursor = answer.get("next")
                if not cursor:
                    break
        self.assertGreater(pages, 1)
        self.assertEqual(seen, ["x100-calibration", "x200-interface", "z300-calibration"])

    def test_cursor_from_another_index_or_garbage_is_refused(self):
        stale = tools.make_cursor(1, "0" * 40)
        self.assertEqual(self.tool("oep_kb_find", {"cursor": stale})["error"], "tool-cursor")
        self.assertEqual(self.tool("oep_kb_find", {"cursor": "v1.!!"})["error"], "tool-cursor")
        self.assertEqual(self.tool("oep_kb_find", {"cursor": "v1." + base64.urlsafe_b64encode(b"[]").decode()})
                         ["error"], "tool-cursor")

    def test_bad_arguments(self):
        self.assertEqual(self.tool("oep_kb_find", {"limit": 5})["error"], "tool-args")
        self.assertEqual(self.tool("oep_kb_find", {"tags": ["topic"]})["error"], "tool-args")
        self.assertEqual(self.tool("oep_kb_find", {"related": {"type": "see-also"}})["error"], "tool-args")
        self.assertEqual(self.tool("oep_kb_find", {"title": 5})["error"], "tool-args")
        self.assertEqual(self.tool("oep_kb_delete", {})["error"], "tool-args")

    def test_stale_index_still_answers_and_says_so(self):
        answer = self.tool("oep_kb_find", head="a" * 40)
        self.assertEqual(len(answer["cards"]), 3)
        self.assertTrue(answer["index"]["stale"])
        self.assertEqual(answer["index"]["builtFrom"], self.core.head())

    def test_no_index_staged(self):
        answer = self.tool("oep_kb_find", stage=())
        self.assertEqual(answer["error"], "index-unavailable")
        self.assertIn("message", answer)

    def test_tool_jobs_make_no_writes(self):
        before = len([call for call in self.core.calls if call[0] == "repo.apply"])
        self.tool("oep_kb_find")
        self.tool("oep_kb_read_card", {"id": "x100-calibration"})
        self.assertEqual(len([call for call in self.core.calls if call[0] == "repo.apply"]), before)


class ReadCardTests(IndexCase):
    def test_read_card_whole(self):
        answer = self.tool("oep_kb_read_card", {"id": "x100-calibration"})
        stored = (self.core.repo / "cards" / "x100-calibration.md").read_text(encoding="utf-8")
        self.assertEqual(answer["text"], stored)
        self.assertNotIn("next", answer)
        self.assertEqual(answer["header"]["origin"], "import")
        self.assertEqual(answer["related"]["out"], [{"type": "see-also", "id": "x200-interface",
                                                     "title": "X200 front panel interface"}])
        self.assertEqual([item["id"] for item in answer["related"]["in"]], ["z300-calibration", "x200-interface"])  # by type, then id
        self.assertEqual(answer["raw"][0]["sha256"], support.SHA_A)
        self.assertFalse(answer["raw"][0]["text"])

    def test_unresolved_relation_has_no_title(self):
        answer = self.tool("oep_kb_read_card", {"id": "z300-calibration"})
        self.assertIn({"type": "replaces", "id": "missing-card", "title": None}, answer["related"]["out"])

    def test_read_card_pages_reassemble(self):
        stored = (self.core.repo / "cards" / "z300-calibration.md").read_text(encoding="utf-8")
        with mock.patch.object(tools, "PAGE_BYTES", 1400):
            text = ""
            cursor = None
            pages = 0
            while True:
                answer = self.tool("oep_kb_read_card", dict({"id": "z300-calibration"}, **({"cursor": cursor}
                                                                                           if cursor else {})))
                self.assertLessEqual(tools.size(answer), 1400)
                self.assertEqual("header" in answer, pages == 0)
                text += answer["text"]
                pages += 1
                cursor = answer.get("next")
                if not cursor:
                    break
        self.assertGreater(pages, 1)
        self.assertEqual(text, stored)

    def test_cursor_of_another_card_is_refused(self):
        cursor = tools.make_cursor(10, self.core.head() + ":x200-interface")
        answer = self.tool("oep_kb_read_card", {"id": "x100-calibration", "cursor": cursor})
        self.assertEqual(answer["error"], "tool-cursor")

    def test_unknown_and_invalid_ids(self):
        self.assertEqual(self.tool("oep_kb_read_card", {"id": "nope"})["error"], "card-not-found")
        self.assertEqual(self.tool("oep_kb_read_card", {"id": "../kb"})["error"], "tool-args")
        self.assertEqual(self.tool("oep_kb_read_card", {})["error"], "tool-args")


class ReadRawTests(IndexCase):
    def test_text_unavailable_before_rebuild(self):
        answer = self.tool("oep_kb_read_raw", {"sha256": SHA_C})
        self.assertEqual(answer["error"], "text-unavailable")

    def test_read_raw_pages_across_byte_ranges_and_multibyte_characters(self):
        self.rebuild()
        self.core.read_range = 7  # splits UTF-8 sequences between repo.read ranges
        expected = RAW_C.decode("utf-8")
        with mock.patch.object(tools, "PAGE_BYTES", 1500):
            text = ""
            cursor = None
            pages = 0
            while True:
                answer = self.tool("oep_kb_read_raw", dict({"sha256": SHA_C}, **({"cursor": cursor}
                                                                                if cursor else {})))
                self.assertNotIn("error", answer, answer)
                self.assertLessEqual(tools.size(answer), 1500)
                self.assertEqual(answer["bytes"], len(RAW_C))
                text += answer["text"]
                pages += 1
                cursor = answer.get("next")
                if not cursor:
                    break
        self.assertGreater(pages, 2)
        self.assertEqual(text, expected)

    def test_read_raw_by_path(self):
        self.rebuild()
        path = self.tool("oep_kb_read_card", {"id": "x100-calibration"})["raw"][0]["path"]
        answer = self.tool("oep_kb_read_raw", {"path": path})
        self.assertEqual(answer["text"], support.RAW_A.decode("utf-8"))
        self.assertEqual(answer["sha256"], support.SHA_A)

    def test_bad_raw_arguments(self):
        self.assertEqual(self.tool("oep_kb_read_raw", {})["error"], "tool-args")
        self.assertEqual(self.tool("oep_kb_read_raw", {"sha256": "ABC"})["error"], "tool-args")
        self.assertEqual(self.tool("oep_kb_read_raw", {"sha256": "0" * 64})["error"], "raw-not-found")
        self.assertEqual(self.tool("oep_kb_read_raw", {"path": "raw/none.txt"})["error"], "raw-not-found")

    def test_cursor_of_another_raw_file_is_refused(self):
        self.rebuild()
        cursor = tools.make_cursor(3, support.SHA_A[:16])
        self.assertEqual(self.tool("oep_kb_read_raw", {"sha256": SHA_C, "cursor": cursor})["error"], "tool-cursor")


class ListTests(IndexCase):
    def stage_summaries(self, job, count):
        summary = self.summary()
        for number in range(count):
            target = job.summary(f"kb-{number:02d}")
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(json.dumps(dict(summary, id=f"kb-{number:02d}")), encoding="utf-8")

    def test_list_pages_every_kb(self):
        job = self.core.job(stage=())
        self.stage_summaries(job, 6)
        seen = []
        cursor = None
        with mock.patch.object(tools, "PAGE_BYTES", 2500):
            while True:
                answer = dispatch.handle({"tool": "oep_kb_list", "args": {"cursor": cursor} if cursor else {}},
                                         job, self.core.host())
                self.assertLessEqual(tools.size(answer), 2500)
                seen += [item["id"] for item in answer["kbs"]]
                cursor = answer.get("next")
                if not cursor:
                    break
        self.assertEqual(seen, [f"kb-{number:02d}" for number in range(6)])

    def test_list_with_granted_kbs_marks_missing_and_stale(self):
        job = self.core.job(stage=())
        self.stage_summaries(job, 1)
        answer = dispatch.handle({"format": "oep.app.tool/v1", "tool": "oep_kb_list", "repositories": [
            {"id": "kb-00", "title": "Granted", "head": "b" * 40}, {"id": "kb-01"}]}, job, self.core.host())
        first, second = answer["kbs"]
        self.assertEqual((first["title"], first["cards"], first.get("stale")), ("Granted", 3, True))
        self.assertIn("error", second)
        self.assertNotIn("cards", second)


class DispatchTests(IndexCase):
    def test_unknown_op_and_bad_input(self):
        self.assertEqual(dispatch.handle({"op": "delete"}, self.core.job(), self.core.host())["reason"]["code"],
                         "run-invalid")
        self.assertFalse(dispatch.handle("text", self.core.job(), self.core.host())["ok"])

    def test_skill_check(self):
        job = self.core.job(stage=(), picks={"s": {"SKILL.md": support.SKILL}})
        result = dispatch.handle({"op": "skill-check", "skill": "s"}, job, self.core.host())
        self.assertTrue(result["ok"], result)

    def test_large_result_goes_to_a_file(self):
        job = self.core.job()
        big = {"items": ["x" * 1000] * 400, "done": True}
        with mock.patch.dict(dispatch.OPERATIONS, {"big": lambda job, host, request: big}):
            result = dispatch.handle({"op": "big"}, job, self.core.host())
        self.assertEqual(result, {"done": True, "ok": True, "itemsCount": 400, "details": "result.json"})
        stored = json.loads((job.out_files / "result.json").read_text(encoding="utf-8"))
        self.assertEqual(len(stored["items"]), 400)

    def test_worker_entry_runs_dispatch(self):
        import importlib.util

        spec = importlib.util.spec_from_file_location("kb_worker", Path(support.PAYLOAD) / "worker.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        with mock.patch.object(module, "handle", return_value={"ok": True}) as handled:
            self.assertEqual(module.run({"op": "index-status"}), {"ok": True})
        handled.assert_called_once_with({"op": "index-status"})


if __name__ == "__main__":
    unittest.main()
