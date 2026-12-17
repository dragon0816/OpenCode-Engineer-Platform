"""Knowledge 1.0.3 stage 5 測試: the question set in questions.json (lenient reading and import, a settings commit),
retrieval with the agent tools' own find and read_card, answering and judging on the Gateway model and with helpers,
and the deterministic expected-card check. Synthetic data only."""

import json
import unittest

import support
from kbapp import bench
from kbapp.commit import kind_of
from test_chain import ChainCase, Page

LEGACY = [
    {"id": "q-interval", "query": "What is the X100 calibration interval?", "answer": "18 months",
     "class": "answerable", "evidence": ["x100-calibration-interval"]},
    {"id": "q-none", "query": "What is the X900 battery life?", "answer": None, "class": "no-evidence", "evidence": []},
]


class ReadingTests(support.TempDir):
    def test_normalize_keeps_the_legacy_shape_and_accepts_other_names(self):
        self.assertEqual(bench.normalize(LEGACY[0]), LEGACY[0])
        other = bench.normalize({"question": " Which panel? ", "expected": "", "cards": "a-card, b-card  bad id!",
                                 "type": "Unanswerable", "extra": 1})
        self.assertEqual((other["query"], other["answer"], other["evidence"], other["class"]),
                         ("Which panel?", None, ["a-card", "b-card", "bad"], "no-evidence"))
        self.assertTrue(other["id"].startswith("q-"))
        self.assertEqual(bench.normalize({"query": "x", "class": "made-up"})["class"], "answerable")
        self.assertEqual(bench.normalize({"問題": "校正週期？", "題型": "沒有答案"})["class"], "no-evidence")
        for item in (None, 3, [], {"answer": "no question"}, {"query": "   "}):
            self.assertIsNone(bench.normalize(item))

    def test_normalize_all_skips_unreadable_items_and_repeated_ids(self):
        questions, skipped = bench.normalize_all([LEGACY[0], {"x": 1}, "Plain question?", dict(LEGACY[0], query="Again?")])
        self.assertEqual(skipped, 1)
        self.assertEqual([item["query"] for item in questions], [LEGACY[0]["query"], "Plain question?", "Again?"])
        self.assertEqual(len({item["id"] for item in questions}), 3)

    def test_parse_legacy_json_and_wrapped_sets(self):
        self.assertEqual(bench.parse("set.json", json.dumps(LEGACY).encode()), (LEGACY, 0))
        wrapped = json.dumps({"sets": [{"name": "a", "questions": LEGACY}]}).encode()
        self.assertEqual(bench.parse("export.json", wrapped)[0], LEGACY)
        self.assertEqual(bench.parse("q.json", json.dumps({"questions": LEGACY[:1]}).encode())[0], LEGACY[:1])

    def test_parse_json_lines_skips_broken_lines(self):
        text = json.dumps(LEGACY[0]) + "\n{broken\n\n" + json.dumps({"question": "Second?"}) + "\n[1, 2]\n"
        questions, skipped = bench.parse("q.jsonl", text.encode())
        self.assertEqual([item["query"] for item in questions], [LEGACY[0]["query"], "Second?"])
        self.assertEqual(skipped, 2)
        # A broken .json file is read line by line, never refused as a whole.
        questions, skipped = bench.parse("broken.json", b'[{"query": "a"},\n{"query": "b"')
        self.assertEqual((questions, skipped), ([], 2))

    def test_parse_csv_with_and_without_a_header(self):
        text = "問題,預期答案,預期卡片,題型\nX100 校正週期？,18 個月,x100-calibration-interval,可回答\n,,,\n,only answer,,\n"
        questions, skipped = bench.parse("set.csv", text.encode("utf-8-sig"))
        self.assertEqual(skipped, 1)
        self.assertEqual((questions[0]["query"], questions[0]["answer"], questions[0]["evidence"], questions[0]["class"]),
                         ("X100 校正週期？", "18 個月", ["x100-calibration-interval"], "answerable"))
        plain, skipped = bench.parse("list.csv", b"First question?,first answer\nSecond question?\n")
        self.assertEqual([(item["query"], item["answer"]) for item in plain],
                         [("First question?", "first answer"), ("Second question?", None)])
        tabbed, _ = bench.parse("list.tsv", b"query\tanswer\nTabbed?\tyes\n")
        self.assertEqual((tabbed[0]["query"], tabbed[0]["answer"]), ("Tabbed?", "yes"))

    def test_parse_text_and_other_encodings(self):
        questions, skipped = bench.parse("list.txt", "# comment\n第一題？\n\nSecond?\n".encode("utf-16"))
        self.assertEqual(([item["query"] for item in questions], skipped), (["第一題？", "Second?"], 0))
        big5, _ = bench.parse("excel.csv", "問題\n校正週期多久？\n".encode("cp950"))
        self.assertEqual(big5[0]["query"], "校正週期多久？")
        self.assertEqual(bench.parse("empty.txt", b""), ([], 0))

    def test_load_of_a_missing_or_broken_file_is_empty(self):
        folder = self.tmp
        self.assertEqual(bench.load(folder), ([], 0))
        (folder / bench.PATH).write_text("{not json", encoding="utf-8")
        self.assertEqual(bench.load(folder), ([], 0))
        (folder / bench.PATH).write_text(json.dumps(LEGACY + [7]), encoding="utf-8")
        self.assertEqual(bench.load(folder), (LEGACY, 1))


class MatchTests(unittest.TestCase):
    def test_terms_of_english_and_chinese_questions(self):
        self.assertEqual(bench.terms("What is the X100 calibration interval?"), ["x100", "calibration", "interval"])
        self.assertEqual(bench.terms("X100 的校正週期是多少？"), ["x100", "校正", "正週", "週期"])

    def test_rank_uses_titles_tags_and_summaries(self):
        cards = [{"id": "a", "title": "X200 front panel", "tags": {"topic": ["interface"]}, "summary": ""},
                 {"id": "b", "title": "X100 calibration interval", "tags": {"topic": ["calibration"]}, "summary": ""},
                 {"id": "c", "title": "Other", "tags": {}, "summary": "Mentions the calibration once."},
                 {"id": "d", "title": "Unrelated", "tags": {}, "summary": ""}]
        self.assertEqual([card["id"] for card in bench.rank(cards, "X100 calibration?")], ["b", "c"])

    def test_parse_answer_forms(self):
        reply = "Found: yes\nCards: `x100-calibration-interval`, gen-1\n\nEvery 18 months."
        self.assertEqual(bench.parse_answer(reply),
                         {"answer": "Every 18 months.", "cards": ["x100-calibration-interval", "gen-1"], "found": True})
        self.assertEqual(bench.parse_answer("```\n**Found:** no\n**Cards:** none\n\nNot in the cards.\n```"),
                         {"answer": "Not in the cards.", "cards": [], "found": False})
        self.assertEqual(bench.parse_answer("Just text."), {"answer": "Just text.", "cards": [], "found": True})
        self.assertEqual(bench.parse_answer(""), {"answer": "", "cards": [], "found": False})

    def test_parse_verdict(self):
        self.assertEqual(bench.parse_verdict("YES\nBoth say 18 months."), (True, "Both say 18 months."))
        self.assertEqual(bench.parse_verdict("**No** - it says 12 months."), (False, "it says 12 months."))
        self.assertEqual(bench.parse_verdict("一致，都說 18 個月。")[0], True)
        self.assertEqual(bench.parse_verdict("I cannot tell.")[0], None)

    def test_grade(self):
        question = bench.normalize(LEGACY[0])
        found = {"answer": "18 months", "cards": ["x100-calibration-interval"], "found": True}
        self.assertTrue(bench.grade(question, found, (True, ""))["match"])
        result = bench.grade(question, dict(found, cards=[]), (True, ""))
        self.assertEqual((result["match"], result["checks"]["cards"]["missing"]), (False, ["x100-calibration-interval"]))
        self.assertFalse(bench.grade(question, found, (False, "12 months"))["match"])
        self.assertFalse(bench.grade(question, found, (None, "?"))["match"])
        self.assertFalse(bench.grade(question, dict(found, found=False))["match"])
        refusal = bench.normalize(LEGACY[1])
        self.assertTrue(bench.grade(refusal, {"answer": "No.", "cards": [], "found": False})["match"])
        self.assertFalse(bench.grade(refusal, found)["match"])
        open_question = bench.normalize({"query": "Anything?"})
        self.assertTrue(bench.grade(open_question, found)["match"])
        self.assertFalse(bench.grade(open_question, dict(found, found=False))["match"])


def answering_model(calls):
    """The Gateway stand-in for stage 5: answers from the cards in the prompt, judges by a number in both texts."""
    def generate(system, user):
        calls.append((system, user))
        if system.startswith("# Check an answer"):
            expected = user.split("# Expected answer", 1)[1].split("# Answer", 1)[0]
            answer = user.split("# Answer", 1)[1]
            agrees = "18" in expected and "18" in answer
            return {"content": ("YES" if agrees else "NO") + "\nSynthetic reason.", "finish": "stop"}
        if "`x100-calibration-interval`" in user and "X100" in user.split("# Cards", 1)[0]:
            return {"content": "Found: yes\nCards: x100-calibration-interval\n\nEvery 18 months.", "finish": "stop"}
        return {"content": "Found: no\nCards: none\n\nThe cards do not say.", "finish": "stop"}
    return generate


@unittest.skipUnless(support.git_available(), "Git is needed for the fake repository")
class StageFiveTests(ChainCase):
    def setUp(self):
        super().setUp()
        panel = support.card_text(card_id="x100-front-panel", title="X100 front panel",
                                  tags="  product: [X100]\n  topic: [interface]\n",
                                  relations="  - type: see-also\n    card: x100-calibration-interval\n")
        picks = {"p1": {"x100-calibration-interval.md": support.card_text(), "x100-front-panel.md": panel,
                        "manual.txt": support.RAW_A}}
        summary = self.page.run("cards", picks=picks)["summary"]
        self.assertEqual(summary["accepted"], 2, summary)
        self.calls = []
        self.core.generate = answering_model(self.calls)

    def ask(self, question, processor="gateway", page=None):
        page = page or self.page
        return page.follow({"op": "ask", "question": question, "processor": processor},
                           stage=[".index/index.sqlite"], processor=processor)

    def test_save_load_and_import_the_question_set(self):
        head = self.core.head()
        _, saved = self.page.job({"op": "questions-save", "questions": LEGACY + [{"bad": 1}], "expectedHead": head},
                                 stage=["questions.json"])
        self.assertTrue(saved["changed"])
        self.assertEqual(kind_of(self.core.head_message()), "settings")
        stored = json.loads((self.core.repo / bench.PATH).read_text(encoding="utf-8"))
        self.assertEqual(stored, LEGACY)  # the legacy format, as exported before
        _, again = self.page.job({"op": "questions-save", "questions": LEGACY, "expectedHead": self.core.head()},
                                 stage=["questions.json"])
        self.assertFalse(again["changed"])
        _, listed = self.page.job({"op": "questions"}, stage=["questions.json"])
        self.assertEqual((listed["questions"], listed["total"]), (LEGACY, 2))
        _, imported = self.page.job({"op": "questions-import"}, picks={"p": {
            "set.csv": "question,answer\nWhat does the front panel have?,One display\n\"broken,\n",
            "more.txt": "Third question?\n"}})
        # An unclosed quote reads to the end of the file: one more question, nothing refused.
        self.assertEqual([item["query"] for item in imported["questions"]],
                         ["Third question?", "What does the front panel have?", "broken,"])  # files in name order
        self.assertEqual(imported["questions"][1]["answer"], "One display")
        self.assertEqual(imported["files"], 2)
        # A KB without a question set lists none.
        _, empty = self.page.job({"op": "questions"}, stage=[])
        self.assertEqual(empty, {"questions": [], "total": 0, "skipped": 0})

    def test_gateway_answers_cites_and_judges(self):
        result = self.ask(LEGACY[0])["summary"]
        self.assertEqual((result["id"], result["found"], result["match"]), ("q-interval", True, True))
        self.assertEqual(result["cited"], [{"id": "x100-calibration-interval", "title": "X100 calibration interval",
                                            "known": True}])
        self.assertEqual(result["answer"], "Every 18 months.")
        self.assertEqual(result["checks"], {"refusal": None, "cards": {"ok": True, "missing": []},
                                            "answer": {"ok": True, "reason": "Synthetic reason."}})
        self.assertEqual(result["retrieved"], 2)  # the ranked card and the card related to it
        answer_prompt, judge_prompt = self.calls
        self.assertIn("Card `x100-calibration-interval`", answer_prompt[1])
        self.assertIn("Card `x100-front-panel`", answer_prompt[1])
        self.assertTrue(judge_prompt[0].startswith("# Check an answer"))

    def test_gateway_refusal_question_and_a_wrong_expected_answer(self):
        refusal = self.ask(LEGACY[1])["summary"]
        self.assertEqual((refusal["found"], refusal["match"], refusal["checks"]["refusal"]), (False, True, {"ok": True}))
        self.assertEqual(len(self.calls), 1, "no judge for a refusal question")
        wrong = self.ask(dict(LEGACY[0], answer="12 months", evidence=["x100-front-panel"]))["summary"]
        self.assertFalse(wrong["match"])
        self.assertEqual(wrong["checks"]["cards"], {"ok": False, "missing": ["x100-front-panel"]})
        self.assertEqual(wrong["checks"]["answer"]["ok"], False)

    def test_gateway_shrinks_the_cards_when_the_context_is_too_long(self):
        from kbapp.host import HostError
        answer = answering_model(self.calls)

        def short_model(system, user):
            if user.count("## Card") > 1:
                raise HostError("context-too-long")
            return answer(system, user)
        self.core.generate = short_model
        result = self.ask(LEGACY[0])["summary"]
        self.assertEqual((result["match"], result["retrieved"]), (True, 1))

    def test_model_failure_is_a_plain_error_of_this_question(self):
        from kbapp.host import HostError

        def down(system, user):
            raise HostError("model-unavailable")
        self.core.generate = down
        self.assertEqual(self.ask(LEGACY[0])["error"], "model-unavailable")

    def test_helpers_answer_and_judge_in_two_runs(self):
        test = self
        tasks = []

        class HelperPage(Page):
            def helper(self, task, number, prompt):
                inputs = {item["path"]: (self.core.tmp / "handles" / item["output"] / item["path"]).read_text(encoding="utf-8")
                          for item in task["inputs"]}
                tasks.append((prompt, inputs))
                folder = self.core.tmp / "handles" / f"bench-helper-{len(tasks)}"
                folder.mkdir(parents=True)
                if "question.md" in inputs:
                    test.assertIn("`answer.md`", prompt)
                    (folder / "answer.md").write_text("Found: yes\nCards: x100-calibration-interval\n\n18 months.",
                                                      encoding="utf-8")
                else:
                    test.assertIn("`verdict.md`", prompt)
                    test.assertIn("18 months", inputs["judge.md"])
                    (folder / "verdict.md").write_text("YES\nSame interval.", encoding="utf-8")
                return folder

        page = HelperPage(self.core, self)
        result = self.ask(LEGACY[0], processor="claude-code", page=page)["summary"]
        self.assertEqual(len(tasks), 2)
        self.assertEqual((result["match"], result["checks"]["answer"]["reason"]), (True, "Same interval."))
        self.assertEqual(self.calls, [], "a helper run never calls the Gateway model")


if __name__ == "__main__":
    unittest.main()
