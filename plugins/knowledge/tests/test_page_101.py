"""Knowledge 1.0.1 page jobs: the stage row's counts, the card panel's raw side view and 設定 → 名稱與說明."""

import json
import os
import unittest

import support
from kbapp import dispatch
from kbapp.commit import kind_of
from kbapp.pageops import locate, merge_ranges
from test_chain import ChainCase


class StageCountTests(ChainCase):
    def test_raw_run_reports_counts_per_stage(self):
        self.page.run("raw", picks={"p1": {"a.txt": support.RAW_A, "b.txt": support.RAW_B, "c.gif": b"GIF89a;"}})
        counts = [result["next"].get("counts") for result in self.page.results if "next" in result]
        self.assertEqual(counts[0], {"files": 3, "converted": 2, "rejected": 1})  # after 轉檔
        self.assertEqual(counts[1], {"files": 2, "processed": 2, "cards": 2})  # after 產生卡片
        steps = [job[0].get("step", "start") for job in self.page.jobs]
        self.assertEqual(steps, ["start", "generate", "place"])

    def test_cards_run_with_no_raw_files_converts_nothing(self):
        card = support.card_text(card_id="x100-again", sha=support.SHA_A)
        self.page.run("raw", picks={"p1": {"a.txt": support.RAW_A}})
        self.page.results.clear()
        self.page.run("cards", picks={"p1": {"x100-again.md": card}})
        first = next(result for result in self.page.results if "next" in result)
        self.assertEqual(first["next"]["counts"]["files"], 0)  # the page shows 轉檔 as 略過

    def test_place_reports_check_then_index_progress(self):
        self.core.calls.clear()
        self.page.run("raw", picks={"p1": {"a.txt": support.RAW_A}})
        place_progress = [params["percent"] for method, params in self.core.calls if method == "progress.emit"]
        self.assertIn(30, place_progress)
        self.assertIn(60, place_progress)

    def test_create_summary_names_the_skill_it_used(self):
        from fakecore import FakeCore
        from test_chain import Page
        core = FakeCore(self.tmp / "plain")
        summary = Page(core, self).run("create", picks={"s": {"SKILL.md": "Just instructions.\n"}}, stage=(),
                                       id="plain-kb", title="Plain notes")["summary"]
        self.assertEqual(summary["skill"], {"name": "Plain notes", "tags": 0, "builtin": False, "adjusted": True})
        core = FakeCore(self.tmp / "none")
        summary = Page(core, self).run("create", stage=(), id="none-kb", title="None")["summary"]
        self.assertEqual((summary["skill"]["builtin"], summary["skill"]["adjusted"]), (True, False))


class RawTextTests(ChainCase):
    def setUp(self):
        super().setUp()
        self.page.run("raw", picks={"p1": {"a.txt": support.RAW_A}})

    def raw_text(self, quotes, sha=support.SHA_A):
        _, result = self.page.job({"op": "raw-text", "sha256": sha, "quotes": quotes},
                                  stage=[".index/text/" + sha + ".txt"])
        return result

    def test_quote_is_located_and_marked(self):
        result = self.raw_text(["Calibration interval:   18\nmonths."])
        self.assertTrue(result["found"])
        start, end = result["marks"][0]
        self.assertEqual(result["text"][start:end], "Calibration interval: 18 months.")
        self.assertEqual(result["length"], len(result["text"]))

    def test_unlocated_quote_shows_the_start_of_the_text(self):
        result = self.raw_text(["Words that are not in the manual."])
        self.assertEqual((result["found"], result["marks"], result["offset"]), (False, [], 0))
        self.assertTrue(result["text"].startswith("Synthetic manual"))

    def test_missing_rendition_and_bad_sha(self):
        self.assertEqual(self.raw_text([], sha="0" * 64)["error"], "text-unavailable")
        self.assertEqual(self.raw_text([], sha="nope")["error"], "run-invalid")

    def test_overlapping_and_nested_quotes_are_marked_once(self):
        # Gemini review 1.0.1: overlapping or nested Evidence quotes made the page repeat text.
        result = self.raw_text(["Calibration interval: 18", "interval: 18 months.", "18"])
        self.assertTrue(result["found"])
        self.assertEqual(len(result["marks"]), 1)
        start, end = result["marks"][0]
        self.assertEqual(result["text"][start:end], "Calibration interval: 18 months.")

    def test_merge_ranges(self):
        self.assertEqual(merge_ranges([(5, 9), (0, 3), (1, 2), (3, 4), (8, 12), (7, 7)]), [[0, 4], [5, 12]])

    def test_locate_ignores_white_space_differences(self):
        self.assertEqual(locate("a  b\n c d", "b c"), (3, 7))
        self.assertIsNone(locate("abc", "   "))


class SettingsTests(ChainCase):
    def settings(self, **values):
        _, result = self.page.job(dict({"op": "settings", "expectedHead": self.core.head()}, **values), stage=["kb.json"])
        return result

    def test_rename_commits_kb_json_as_a_settings_commit(self):
        result = self.settings(title="Renamed instruments", about="New about")
        self.assertTrue(result["changed"])
        self.assertEqual(result["head"], self.core.head())
        self.assertEqual(kind_of(self.core.head_message()), "settings")
        kb = json.loads((self.core.repo / "kb.json").read_text(encoding="utf-8"))
        self.assertEqual((kb["title"], kb["about"], kb["id"]), ("Renamed instruments", "New about", "example-kb"))

    def test_same_size_rewrite_in_the_same_tick_is_committed(self):
        # 1.0.3 flake (KeyError 'changed'): a kb.json of the same size and timestamp as the committed one looked
        # unchanged to Git's stat cache, so the fake core's commit failed with "nothing to commit".
        target = self.core.repo / "kb.json"
        old = target.stat()
        data = target.read_bytes().replace(b"Example instruments", b"Renamed instruments")
        self.assertEqual(len(data), old.st_size)
        job = self.core.job(stage=("kb.json",))
        written = job.write_out("kb.json", data)
        os.utime(written, ns=(old.st_atime_ns, old.st_mtime_ns))
        head = self.core.head()
        reply = self.core.apply(job, "Rename\n\nRun: s-same-tick\nKind: settings\n", head)
        self.assertNotEqual(reply["head"], head)
        self.assertEqual(target.read_bytes(), data)
        self.assertEqual(self.core.git("show", "HEAD:kb.json").stdout.encode("utf-8"), data)

    def test_unchanged_values_make_no_commit(self):
        head = self.core.head()
        result = self.settings(title="Example instruments", about="Synthetic")
        self.assertEqual((result["changed"], self.core.head()), (False, head))

    def test_invalid_title_and_stale_head(self):
        self.assertEqual(self.settings(title="  ")["error"], "run-invalid")
        _, result = self.page.job({"op": "settings", "expectedHead": "0" * 40, "title": "X"}, stage=["kb.json"])
        self.assertEqual(result["error"], "repo-changed")

    def test_index_after_a_rename_carries_the_new_title(self):
        self.settings(title="Renamed instruments")
        result = self.page.follow({"op": "index", "expectedHead": self.core.head()},
                                  stage=["kb.json", "skill/", "cards/", ".index/text/"])
        self.assertIn("summary", result, result)
        summary = json.loads((self.core.repo / ".index" / "summary.json").read_text(encoding="utf-8"))
        self.assertIn("Renamed instruments", json.dumps(summary, ensure_ascii=False))


if __name__ == "__main__":
    unittest.main()
