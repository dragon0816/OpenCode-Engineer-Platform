"""Knowledge 1.0.1 stage layout: ① store raw files, ② make cards for pending raw files, ③ check again, 選用
(selection.json) honoured by ② and by the index the agent tools read, and the lists the stage tabs show."""

import json
import re
import unittest
from pathlib import Path

import fixtures
import support
from kbapp import selection
from kbapp.commit import kind_of
from kbapp.skill import parse_skill
from test_chain import ChainCase

UI = Path(__file__).resolve().parent.parent / "payload" / "ui"


class StageTests(ChainCase):
    def store(self, files):
        return self.page.run("store", picks={"p1": files})["summary"]

    def generate(self):
        return self.page.run("generate", stage=("kb.json", "skill/", "selection.json", ".index/"))

    def raw_list(self):
        _, result = self.page.job({"op": "raw-list"}, stage=["kb.json", "selection.json", ".index/index.sqlite"])
        return {item["name"]: item for item in result["raw"]}

    def test_store_keeps_raw_files_without_cards(self):
        summary = self.store({"a.txt": support.RAW_A, "b.txt": support.RAW_B, "c.gif": b"GIF89a;"})
        self.assertEqual(sorted(item["name"] for item in summary["stored"]), ["a.txt", "b.txt"])
        self.assertEqual([item["name"] for item in summary["rejected"]], ["c.gif"])
        self.assertEqual(kind_of(self.core.head_message()), "import")  # 撤銷上一次 can take it back
        self.assertEqual(list((self.core.repo / "cards").glob("*.md")) if (self.core.repo / "cards").exists() else [], [])
        rows = self.raw_list()
        # Names as the person gave them: no hash prefix (the path keeps it).
        self.assertEqual(set(rows), {"a.txt", "b.txt"})
        self.assertTrue(all(row["path"].endswith("-" + name) for name, row in rows.items()))
        self.assertTrue(all(row["converted"] and not row["processed"] and row["used"] for row in rows.values()))
        # Storing the same files again changes nothing.
        head = self.core.head()
        self.assertEqual(self.store({"a.txt": support.RAW_A})["commit"], None)
        self.assertEqual(self.core.head(), head)

    def test_store_counts_scanned_files_read_with_ocr(self):
        self.core.ocr = fixtures.default_ocr
        scan = fixtures.pdf([("image", None)] * 2)
        summary = self.store({"scan-b.pdf": scan, "a.txt": support.RAW_A})
        self.assertEqual(summary["ocr"], 1)
        self.assertEqual(sorted(item["name"] for item in summary["stored"]), ["a.txt", "scan-b.pdf"])

    def test_generate_makes_cards_for_pending_used_raw_files_only(self):
        self.store({"a.txt": support.RAW_A, "b.txt": support.RAW_B})
        _, result = self.page.job({"op": "select", "raw": {support.SHA_B: False}, "expectedHead": self.core.head()},
                                  stage=["selection.json"])
        self.assertTrue(result["changed"])
        self.assertEqual(kind_of(self.core.head_message()), "settings")
        self.page.follow({"op": "index", "expectedHead": self.core.head()}, stage=["kb.json", "skill/", "cards/", ".index/text/"])
        summary = self.generate()["summary"]
        self.assertEqual(summary["accepted"], 1)
        rows = self.raw_list()
        self.assertTrue(rows["a.txt"]["processed"])
        self.assertEqual(rows["a.txt"]["cards"], 1)
        self.assertEqual((rows["b.txt"]["processed"], rows["b.txt"]["used"]), (False, False))
        # Nothing left to do: the next ② run ends at once without a commit.
        head = self.core.head()
        summary = self.generate()["summary"]
        self.assertEqual((summary["commit"], summary["pending"], self.core.head()), (None, 0, head))

    def test_raw_list_in_a_run_request_must_be_sha256s(self):
        # Gemini review 1.0.1: request["raw"] becomes output folder names (cards/<sha>/, parts/<sha>/).
        self.store({"a.txt": support.RAW_A})
        for bad in (["../escape"], [support.SHA_A.upper()], "not-a-list", [support.SHA_A, 7]):
            _, result = self.page.job({"op": "run", "kind": "generate", "processor": "gateway", "step": "generate",
                                       "expectedHead": self.core.head(), "raw": bad},
                                      stage=["kb.json", "skill/", "selection.json", ".index/"])
            self.assertEqual(result.get("error"), "run-invalid", bad)
        from kbapp.runner import raw_list
        self.assertEqual(raw_list([support.SHA_A]), [support.SHA_A])
        self.assertIsNone(raw_list(["a" * 63]))

    def test_excluded_cards_stay_in_cards_but_leave_the_index(self):
        self.page.run("raw", picks={"p1": {"a.txt": support.RAW_A, "b.txt": support.RAW_B}})
        cards = sorted(path.stem for path in (self.core.repo / "cards").glob("*.md"))
        self.assertEqual(len(cards), 2)
        _, result = self.page.job({"op": "select", "cards": {cards[0]: False}, "expectedHead": self.core.head()},
                                  stage=["selection.json"])
        self.assertTrue(result["changed"])
        self.page.follow({"op": "index", "expectedHead": self.core.head()}, stage=["kb.json", "skill/", "cards/", ".index/text/"])
        summary = json.loads((self.core.repo / ".index" / "summary.json").read_text(encoding="utf-8"))
        self.assertEqual(summary["cards"], 1)
        _, listed = self.page.job({"op": "card-list"}, stage=["cards/", "selection.json"])
        self.assertEqual([(item["id"], item["used"]) for item in listed["cards"]], [(cards[0], False), (cards[1], True)])
        # The agent tools read the index: the left-out card is not found; the panel still shows it from its file.
        _, browsed = self.page.job({"op": "browse"}, stage=[".index/"])
        self.assertEqual([item["id"] for item in browsed["cards"]], [cards[1]])
        _, card = self.page.job({"op": "card", "id": cards[0]}, stage=[".index/", "cards/" + cards[0] + ".md"])
        self.assertEqual((card["id"], card["used"]), (cards[0], False))
        self.assertEqual([section["name"] for section in card["sections"]][:2], ["Summary", "Evidence"])
        # Using it again brings it back.
        self.page.job({"op": "select", "cards": {cards[0]: True}, "expectedHead": self.core.head()}, stage=["selection.json"])
        self.page.follow({"op": "index", "expectedHead": self.core.head()}, stage=["kb.json", "skill/", "cards/", ".index/text/"])
        summary = json.loads((self.core.repo / ".index" / "summary.json").read_text(encoding="utf-8"))
        self.assertEqual(summary["cards"], 2)

    def test_select_without_changes_makes_no_commit(self):
        head = self.core.head()
        _, result = self.page.job({"op": "select", "cards": {"not-a-card": True}, "raw": {"bad": False},
                                   "expectedHead": head}, stage=["selection.json"])
        self.assertEqual((result["changed"], self.core.head()), (False, head))

    def test_verify_checks_every_card_again(self):
        self.page.run("raw", picks={"p1": {"a.txt": support.RAW_A}})
        stage = ["kb.json", "skill/", "cards/", ".index/index.sqlite"]
        _, result = self.page.job({"op": "verify"}, stage=stage)
        self.assertEqual((result["checked"], result["accepted"], result["rejected"]), (1, 1, []))
        card = next((self.core.repo / "cards").glob("*.md"))
        card.write_text(card.read_text(encoding="utf-8").replace("topic: [calibration]", "topic: [unknown-topic]"),
                        encoding="utf-8")
        _, result = self.page.job({"op": "verify"}, stage=stage)
        self.assertEqual(result["accepted"], 0)
        self.assertEqual(result["rejected"][0]["code"], "tag-value")


class BrowseRelatedTests(ChainCase):
    def test_browse_filters_by_a_related_card(self):
        summary = self.page.run("cards", picks={"p1": {
            "x100-calibration.md": support.card_text(card_id="x100-calibration"),
            "x200-calibration.md": support.card_text(card_id="x200-calibration", title="X200 calibration",
                                      relations="  - type: see-also\n    card: x100-calibration\n"),
            "manual.txt": support.RAW_A}})["summary"]
        self.assertEqual(summary["rejected"], [])
        stage = [".index/"]
        _, everything = self.page.job({"op": "browse"}, stage=stage)
        self.assertEqual(len(everything["cards"]), 2)
        self.assertIn("see-also", everything["relations"])
        _, related = self.page.job({"op": "browse", "related": {"card": "x100-calibration", "type": ""}}, stage=stage)
        self.assertEqual([item["id"] for item in related["cards"]], ["x200-calibration"])


class SelectionFileTests(unittest.TestCase):
    def test_missing_or_bad_file_excludes_nothing(self):
        import tempfile
        with tempfile.TemporaryDirectory() as folder:
            repo = Path(folder)
            self.assertEqual(selection.load(repo).cards_excluded, set())
            (repo / "selection.json").write_text("not json", encoding="utf-8")
            self.assertEqual(selection.load(repo).raw_excluded, set())
            (repo / "selection.json").write_text(json.dumps({"rawExcluded": ["x", "a" * 64], "cardsExcluded": ["Bad Id", "ok"]}),
                                                 encoding="utf-8")
            loaded = selection.load(repo)
            self.assertEqual((loaded.raw_excluded, loaded.cards_excluded), ({"a" * 64}, {"ok"}))


class ExampleSkillTests(unittest.TestCase):
    def test_the_downloadable_example_follows_the_contract(self):
        source = (UI / "example-skill.js").read_text(encoding="utf-8")
        text = re.search(r"exampleSkill = `(.*?)`;", source, re.S).group(1)
        self.assertNotIn("${", text)
        skill = parse_skill(text.encode("utf-8"))
        self.assertTrue(skill.exact)
        self.assertEqual(list(skill.tags), ["product", "topic"])
        self.assertEqual([section.name for section in skill.sections], ["規格表"])


class CardPanelNameTests(ChainCase):
    """1.0.3: the card panel names cited raw files as people gave them (pageops.shown_name), like stage 1."""

    def setUp(self):
        super().setUp()
        panel = support.card_text(card_id="x100-front-panel", title="X100 front panel",
                                  tags="  product: [X100]\n  topic: [interface]\n")
        picks = {"p1": {"x100-calibration-interval.md": support.card_text(), "x100-front-panel.md": panel,
                        "manual.txt": support.RAW_A}}
        self.assertEqual(self.page.run("cards", picks=picks)["summary"]["accepted"], 2)

    def test_card_panel_names_raw_files_without_the_hash_prefix(self):
        _, card = self.page.job({"op": "card", "id": "x100-calibration-interval"}, stage=[".index/"])
        self.assertEqual(card["raw"][0]["name"], "manual.txt")
        self.assertTrue(card["raw"][0]["path"].endswith("-manual.txt"))
        # A card left out of the index (選用) is read from its file with the same name.
        self.page.job({"op": "select", "cards": {"x100-front-panel": False}, "expectedHead": self.core.head()},
                      stage=["selection.json"])
        self.page.follow({"op": "index", "expectedHead": self.core.head()},
                         stage=["kb.json", "skill/", "cards/", ".index/text/"])
        _, unused = self.page.job({"op": "card", "id": "x100-front-panel"},
                                  stage=[".index/", "cards/x100-front-panel.md"])
        self.assertEqual((unused["used"], unused["raw"][0]["name"]), (False, "manual.txt"))



if __name__ == "__main__":
    unittest.main()
