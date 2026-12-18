"""Knowledge 1.0.6 field-test fixes on the worker side: per-file outcomes of a ② run (cards, empty, rejected), the
all-empty case and 「改用內建通用 Skill 重新擷取」 (a Skill change with no pick), and cards whose sections or citations
were slightly off being stored in the exact format instead of being refused. Synthetic data only."""

import hashlib
import json
import re
import unittest

import support
import test_chain
from kbapp.header import parse_document
from kbapp.runner import CARD_MARK
from test_chain import SHA_LINE, generated_card

RAW_C = b"Synthetic notes about the fictional X300 bench instrument.\n\nThe X300 has a blue handle.\n"
SHA_C = hashlib.sha256(RAW_C).hexdigest()
GENERATE_STAGE = ("kb.json", "skill/", "selection.json", ".index/")


def plain_card(sha):
    """A card the built-in general Skill accepts (no tags, only Summary and Evidence)."""
    return support.card_text(card_id="note-" + sha[:8], title="Note " + sha[:8], sha=sha, tags=None,
                             body="\n## Summary\nA synthetic note.\n\n## Evidence\n> Synthetic manual. [raw 1]\n")


class Stage106Case(test_chain.ChainCase):
    def store(self, files):
        return self.page.run("store", picks={"p1": files})["summary"]

    def generate(self):
        return self.page.run("generate", stage=GENERATE_STAGE)


class OutcomeTests(Stage106Case):
    def setUp(self):
        super().setUp()
        self.store({"a.txt": support.RAW_A, "b.txt": support.RAW_B, "c.txt": RAW_C})

    def test_each_raw_file_has_an_outcome(self):
        def mixed(system, user):
            sha = SHA_LINE.search(user).group(1)
            if sha == support.SHA_A:
                return {"content": CARD_MARK + "\n" + generated_card(sha), "finish": "stop"}
            if sha == SHA_C:  # a tag value the Skill does not allow: the only card of this file is refused
                return {"content": CARD_MARK + "\n" + generated_card(sha, topic="colour"), "finish": "stop"}
            return {"content": "", "finish": "stop"}  # nothing the Skill asks for
        self.core.generate = mixed
        summary = self.generate()["summary"]
        files = {item["name"]: item for item in summary["files"]}
        self.assertEqual(set(files), {"a.txt", "b.txt", "c.txt"})
        self.assertEqual((files["a.txt"]["outcome"], files["a.txt"]["cards"]), ("cards", 1))
        self.assertEqual((files["b.txt"]["outcome"], files["b.txt"]["cards"]), ("empty", 0))
        self.assertEqual((files["c.txt"]["outcome"], files["c.txt"]["refused"]), ("rejected", 1))
        self.assertEqual(files["c.txt"]["reason"]["code"], "tag-value")
        self.assertEqual(summary["accepted"], 1)
        self.assertTrue(summary["commit"])

    def test_every_file_empty_then_the_built_in_skill_makes_cards(self):
        """The field case: the example datasheet Skill on research notes; the model rightly made no card at all."""
        def model(system, user):
            sha = SHA_LINE.search(user).group(1)
            if "example-instrument-specs" in system:
                return {"content": "", "finish": "stop"}
            return {"content": CARD_MARK + "\n" + plain_card(sha), "finish": "stop"}
        self.core.generate = model
        head = self.core.head()
        summary = self.generate()["summary"]
        self.assertEqual([item["outcome"] for item in summary["files"]], ["empty"] * 3)
        self.assertEqual((summary["commit"], summary["accepted"], summary["rejected"]), (None, 0, []))
        self.assertEqual(self.core.head(), head)

        # 改用內建通用 Skill 重新擷取: a Skill change with nothing picked, over the files that are still waiting.
        summary = self.page.run("skill", stage=("kb.json", "skill/", "selection.json", ".index/"))["summary"]
        self.assertEqual(summary["accepted"], 3, summary)
        self.assertEqual([item["outcome"] for item in summary["files"]], ["cards"] * 3)
        skill = (self.core.repo / "skill" / "SKILL.md").read_text(encoding="utf-8")
        self.assertIn("General (built-in)", skill)
        # The files the Skill worked on are recorded, so ② has nothing left to do.
        kb = json.loads((self.core.repo / "kb.json").read_text(encoding="utf-8"))
        self.assertEqual(sorted(kb["skillRaw"]), sorted([support.SHA_A, support.SHA_B, SHA_C]))
        self.assertEqual(self.generate()["summary"]["pending"], 0)

    def test_a_card_with_sections_out_of_order_is_stored_in_order(self):
        def model(system, user):
            sha = SHA_LINE.search(user).group(1)
            card = generated_card(sha)
            header, rest = card.split("\n## Summary", 1)
            body = ("\n## Specifications\n| a | b |\n| --- | --- |\n| c | d |\n\n## Evidence\n"
                    "> Calibration interval: 18 months.\n(Raw 1, p. 2)\n\n## Summary\nEvery 18 months.\n")
            return {"content": CARD_MARK + "\n" + header + body, "finish": "stop"}
        self.core.generate = model
        summary = self.generate()["summary"]
        self.assertEqual((summary["accepted"], summary["rejected"]), (3, []))
        stored = (self.core.repo / "cards" / ("gen-" + support.SHA_A[:8] + ".md")).read_bytes()
        header, body, _ = parse_document(stored)
        self.assertEqual(header["format"], "oep.card/1")
        self.assertEqual(re.findall(r"^## (.+)$", body, re.M), ["Summary", "Evidence", "Specifications"])
        self.assertIn("> Calibration interval: 18 months. [raw 1, p. 2]\n", body)


class CardFormatPromptTests(unittest.TestCase):
    def test_the_card_format_states_the_section_order(self):
        text = (support.PAYLOAD / "prompts" / "card-format.md").read_text(encoding="utf-8")
        self.assertIn("1. `## Summary`", text)
        self.assertIn("2. `## Evidence`", text)
        self.assertIn("3. the Skill's sections", text)
