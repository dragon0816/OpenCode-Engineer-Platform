"""The page's run chain (KNOWLEDGE_PIPELINE_PAGE.md §3), driven the way ui/runs.js drives it."""

import hashlib
import json
import os
import re
import shutil
import unittest

import fixtures
import support
from fakecore import FakeCore
from kbapp import dispatch
from kbapp.commit import kind_of
from kbapp.header import parse_document
from kbapp.runner import CARD_MARK

GIF = b"GIF89a\x01\x00\x01\x00\x00\x00\x00;"
SHA_LINE = re.compile(r"Raw file SHA-256: ([0-9a-f]{64})")
NEW_SKILL = support.SKILL.replace("values: [calibration, interface, safety, specifications]",
                                  "values: [calibration, interface]")


def generated_card(sha, topic="calibration"):
    return support.card_text(card_id="gen-" + sha[:8], title="Generated " + sha[:8], sha=sha,
                             tags=f"  product: [X100]\n  topic: [{topic}]\n")


def model(system, user):
    sha = SHA_LINE.search(user).group(1)
    return {"content": CARD_MARK + "\n" + generated_card(sha), "finish": "stop"}


class Page:
    """Follows a run like ui/runs.js: next → helper tasks → next job; summary ends it."""

    def __init__(self, core, test):
        self.core = core
        self.test = test
        self.jobs = []
        self.results = []
        self.helper_calls = []

    def job(self, input, picks=None, stage=(), outputs=None):
        job = self.core.job(stage=tuple(stage), picks=picks, outputs=outputs)
        result = dispatch.handle(input, job, self.core.host())
        self.jobs.append((input, list(stage), job))
        self.results.append(result)
        return job, result

    def helper(self, task, number, prompt):
        self.test.assertTrue(prompt, "every helper task gets a prompt")
        inputs = {}
        for item in task["inputs"]:
            inputs[item["path"]] = (self.core.tmp / "handles" / item["output"] / item["path"]).read_text(encoding="utf-8")
        self.helper_calls.append(task)
        folder = self.core.tmp / "handles" / f"helper-{len(self.helper_calls)}"
        folder.mkdir(parents=True)
        part = next(text for path, text in inputs.items() if path.startswith("parts/"))
        sha = SHA_LINE.search(part).group(1)
        (folder / f"gen-{sha[:8]}.md").write_bytes(generated_card(sha).encode("utf-8"))
        return folder

    def run(self, kind, picks=None, processor="gateway", stage=("kb.json", "skill/"), **extra):
        input = dict({"op": "run", "kind": kind, "expectedHead": self.core.head(), "processor": processor}, **extra)
        return self.follow(input, picks, stage, processor)

    def follow(self, input, picks=None, stage=(), processor="gateway"):
        outputs = {}
        spec = {"input": input, "picks": True, "stage": stage}
        for number in range(1, 40):
            job, result = self.job(spec["input"], picks if spec["picks"] else None, spec["stage"], outputs)
            if "summary" in result or "error" in result:
                return result
            following = result["next"]
            name = f"out-{len(self.core.calls)}-{number}"
            self.core.keep_output(job, name)
            if isinstance(following.get("outputs"), list):
                outputs = {handle: self.core.tmp / "handles" / handle for handle in following["outputs"]}
            outputs[name] = self.core.tmp / "handles" / name
            for index, task in enumerate(following.get("helpers") or []):
                self.test.assertNotEqual(processor, "gateway")
                task = dict(task, inputs=[dict(item, output=name) if item.get("output") == "$self" else item
                                          for item in task["inputs"]])
                folder = self.helper(task, index, task.get("prompt") or following.get("helperPrompt"))
                outputs[folder.name] = folder
            spec = {"input": following["input"], "picks": bool(following.get("picks")),
                    "stage": following.get("stage") or ()}
        raise AssertionError("the run did not end")


@unittest.skipUnless(support.git_available(), "Git is needed for the fake repository")
class ChainCase(support.TempDir):
    def setUp(self):
        super().setUp()
        self.core = FakeCore(self.tmp)
        self.core.generate = model
        self.page = Page(self.core, self)
        result = self.page.run("create", picks={"skill-pick": {"SKILL.md": support.SKILL}}, stage=(),
                               id="example-kb", title="Example instruments", about="Synthetic")
        self.assertIn("summary", result, result)
        self.page.jobs.clear()

    def head_card(self, card_id):
        header, _, _ = parse_document((self.core.repo / "cards" / (card_id + ".md")).read_bytes())
        return header


class RunTests(ChainCase):
    def test_create_makes_the_first_commit_and_index(self):
        self.assertEqual(kind_of(self.core.head_message()), "skill")
        self.assertTrue((self.core.repo / ".index" / "index.sqlite").is_file())

    def test_create_failure_is_an_error_answer(self):
        core = FakeCore(self.tmp / "second")
        result = Page(core, self).run("create", picks={"s": {"SKILL.md": support.SKILL}}, stage=(),
                                      id="Not An Id", title="Other")
        self.assertEqual(result["error"], "run-invalid")
        self.assertIsNone(core.head())

    def create(self, name, picks, title="Other"):
        core = FakeCore(self.tmp / name)
        result = Page(core, self).run("create", picks=picks, stage=(), id="other-kb", title=title)
        self.assertIn("summary", result, result)
        stored = (core.repo / "skill" / "SKILL.md").read_bytes()
        return core, stored

    def test_create_accepts_a_skill_without_a_header(self):
        text = "Extract the named entities of each document.\n\nQuote the passages that mention them word for word.\n"
        core, stored = self.create("plain", {"s": {"SKILL.md": "﻿\r\n" + text}}, title="Entity notes")
        header, body, _ = parse_document(stored)
        self.assertEqual(header, {"name": "Entity notes", "card-format": "oep.card/1"})
        self.assertEqual(body.strip("\n"), text.strip("\n"))
        self.assertIn("Entity notes", core.head_message())

    def test_create_without_a_skill_uses_the_built_in_one(self):
        from kbapp.skill import BUILTIN_NAME, builtin_bytes
        _, stored = self.create("none", None)
        self.assertEqual(stored, builtin_bytes())
        self.assertEqual(parse_document(stored)[0]["name"], BUILTIN_NAME)
        _, stored = self.create("empty", {"s": {"SKILL.md": " \n\n"}})
        self.assertEqual(stored, builtin_bytes())

    def test_create_keeps_a_conforming_skill_unchanged(self):
        _, stored = self.create("exact", {"s": {"SKILL.md": support.SKILL}})
        self.assertEqual(stored, support.SKILL.encode("utf-8"))

    def test_create_accepts_a_skill_with_a_broken_header(self):
        text = "---\nname: broken\ntags:\n  a: {}\n\tbad: line\n---\nInstructions.\n"
        _, stored = self.create("broken", {"s": {"notes.md": text}})
        header, body, _ = parse_document(stored)
        self.assertEqual(header["name"], "broken")
        self.assertNotIn("tags", header)
        self.assertIn("Instructions.", body)
        self.assertIn("bad: line", body)  # what could not be read stays in the instructions

    def test_raw_run_on_gateway(self):
        picks = {"p1": {"a.txt": support.RAW_A, "b.txt": support.RAW_B, "picture.gif": GIF}}
        summary = self.page.run("raw", picks=picks)["summary"]
        self.assertEqual((summary["accepted"], summary["updated"]), (2, 0))
        self.assertEqual([(item["name"], item["code"]) for item in summary["rejected"]],
                         [("picture.gif", "image-format")])
        self.assertEqual(summary["commit"], self.core.head())
        self.assertEqual(kind_of(self.core.head_message()), "import")
        steps = [input.get("step", "start") for input, _, _ in self.page.jobs]
        self.assertEqual(steps, ["start", "generate", "place"])
        kb = json.loads((self.core.repo / "kb.json").read_text(encoding="utf-8"))
        self.assertEqual(sorted(kb["skillRaw"]), sorted([support.SHA_A, support.SHA_B]))
        self.assertEqual(self.head_card("gen-" + support.SHA_A[:8])["origin"], "skill")
        # Path ① keeps the renditions in .index/text, so tools can read raw text at once.
        self.assertTrue((self.core.repo / ".index" / "text" / (support.SHA_A + ".txt")).is_file())

    def test_raw_run_with_a_helper(self):
        picks = {"p1": {"a.txt": support.RAW_A, "b.txt": support.RAW_B}}
        summary = self.page.run("raw", picks=picks, processor="claude-code")["summary"]
        self.assertEqual(summary["accepted"], 2)
        self.assertEqual(len(self.page.helper_calls), 2)
        task = self.page.helper_calls[0]
        self.assertEqual(task["inputs"][0]["path"], "SKILL.md")
        self.assertIn("a.txt", [call["label"] for call in self.page.helper_calls])
        steps = [input.get("step", "start") for input, _, _ in self.page.jobs]
        self.assertEqual(steps, ["start", "prepare", "place"])

    def test_large_helper_run_keeps_next_within_the_frame(self):
        # Regression: every task repeated the full prompt, so ~60 files exceeded the frame and next was dropped.
        raws = {f"manual-{n:03}.txt": b"Synthetic manual %d for a fictional bench instrument.\n" % n for n in range(200)}
        summary = self.page.run("raw", picks={"p1": raws}, processor="codex")["summary"]
        self.assertEqual(summary["accepted"], 200)
        prepared = next(result for result in self.page.results if result.get("next", {}).get("helpers"))
        self.assertLessEqual(len(json.dumps(prepared, ensure_ascii=True)), dispatch.RESULT_BYTES)
        self.assertEqual(len(prepared["next"]["helpers"]), 200)
        self.assertTrue(prepared["next"]["helperPrompt"])
        self.assertTrue(all("prompt" not in task for task in prepared["next"]["helpers"]))

    def test_large_summary_keeps_the_envelope_and_totals(self):
        # Regression: a summary above the frame lost its top-level lists and the page saw neither summary nor next.
        bad = {f"bad-{n:03}.md": support.card_text(card_id=f"bad-{n:03}", tags="  product: [X100]\n")
               for n in range(700)}
        bad["manual.txt"] = support.RAW_A
        result = self.page.run("cards", picks={"p1": bad})
        self.assertIn("summary", result)
        summary = result["summary"]
        self.assertLessEqual(len(json.dumps(result, ensure_ascii=True)), dispatch.RESULT_BYTES)
        self.assertEqual(summary["rejectedTotal"], 700)
        self.assertLess(len(summary["rejected"]), 700)
        self.assertGreater(len(summary["rejected"]), 0)
        self.assertEqual(summary["rejected"][0]["code"], "tag-required")
        self.assertEqual((summary["removedTotal"], summary["removed"]), (0, []))
        self.assertEqual(result["details"], "result.json")

    def test_cards_run_rejections_use_page_codes(self):
        bad = support.card_text(card_id="bad-card", tags="  product: [X100]\n")
        picks = {"p1": {"good-card.md": support.card_text(card_id="good-card"), "bad-card.md": bad,
                        "manual.txt": support.RAW_A}}
        summary = self.page.run("cards", picks=picks)["summary"]
        self.assertEqual(summary["accepted"], 1)
        rejected = summary["rejected"]
        self.assertEqual([(item["name"], item["code"], item["params"]) for item in rejected],
                         [("bad-card.md", "tag-required", {"tag": "topic"})])
        self.assertEqual(rejected[0]["reason"]["code"], "card-tag-required")
        self.assertEqual(self.head_card("good-card")["origin"], "import")
        self.assertTrue((self.core.repo / ".index" / "text" / (support.SHA_A + ".txt")).is_file())

    def test_raw_missing_carries_the_full_sha(self):
        orphan = support.card_text(card_id="orphan", sha="e" * 64)
        summary = self.page.run("cards", picks={"p1": {"orphan.md": orphan}})["summary"]
        self.assertEqual(summary["rejected"][0]["code"], "raw-missing")
        self.assertEqual(summary["rejected"][0]["params"], {"sha256": "e" * 64})
        self.assertIsNone(summary["commit"])

    def test_skill_change_redoes_cards_and_removes_failing_imports(self):
        self.page.run("raw", picks={"p1": {"a.txt": support.RAW_A}})
        safety = support.card_text(card_id="x100-safety", tags="  product: [X100]\n  topic: [safety]\n")
        self.page.run("cards", picks={"p1": {"x100-safety.md": safety}})
        self.page.jobs.clear()
        summary = self.page.run("skill", picks={"new-skill": {"SKILL.md": NEW_SKILL}})["summary"]
        self.assertEqual(summary["updated"], 1)
        self.assertEqual([(item["id"], item["code"], item["params"]) for item in summary["removed"]],
                         [("x100-safety", "tag-value", {"tag": "topic", "value": "safety"})])
        self.assertEqual(kind_of(self.core.head_message()), "skill")
        self.assertIn("values: [calibration, interface]",
                      (self.core.repo / "skill" / "SKILL.md").read_text(encoding="utf-8"))
        steps = [input.get("step", "start") for input, _, _ in self.page.jobs]
        self.assertEqual(steps, ["start", "generate", "place"])
        self.assertEqual(self.page.jobs[1][1], ["kb.json", "skill/", ".index/"])

    def test_skill_change_lists_only_removed_imports_with_their_titles(self):
        # Regression: replaced cards the Skill made were listed as "imported cards removed", and titles were ids.
        self.page.run("raw", picks={"p1": {"a.txt": support.RAW_A}})
        safety = support.card_text(card_id="x100-safety", title="X100 safety notes",
                                   tags="  product: [X100]\n  topic: [safety]\n")
        self.page.run("cards", picks={"p1": {"x100-safety.md": safety}})

        def renamed(system, user):
            sha = SHA_LINE.search(user).group(1)
            return {"content": CARD_MARK + "\n" + support.card_text(card_id="renamed-" + sha[:8], sha=sha),
                    "finish": "stop"}
        self.core.generate = renamed
        summary = self.page.run("skill", picks={"new-skill": {"SKILL.md": NEW_SKILL}})["summary"]
        self.assertEqual([(item["id"], item["title"]) for item in summary["removed"]], [("x100-safety", "X100 safety notes")])
        self.assertFalse((self.core.repo / "cards" / ("gen-" + support.SHA_A[:8] + ".md")).exists(),
                         "the replaced Skill card is still removed in the commit")

    @unittest.skipUnless(os.name == "nt", "a junction needs Windows")
    def test_skipped_links_are_names_in_one_list(self):
        # Regression: place and convert listed skipped links as reason dicts while the summary listed names, and the
        # links the worker skipped in helper outputs never reached the summary.
        import _winapi
        from unittest import mock
        target = self.tmp / "elsewhere"
        target.mkdir()
        original = self.core.job

        def job_with_link(*args, **kwargs):  # a link inside a staged helper output of the place job
            job = original(*args, **kwargs)
            helpers = [path for path in (job.inputs / "outputs").glob("helper-*")]
            if helpers:
                _winapi.CreateJunction(str(target), str(helpers[0] / "linked"))
            return job
        self.core.job = job_with_link
        with mock.patch("kbapp.jobdir.Job.skipped_links", return_value=["picked link"]):
            summary = self.page.run("raw", picks={"p1": {"a.txt": support.RAW_A}}, processor="codex")["summary"]
        self.assertEqual(summary["accepted"], 1)
        self.assertEqual(summary["skipped"], ["linked", "picked link"])

    def test_changed_head_fails_the_run(self):
        head = self.core.head()
        result = self.page.run("cards", picks={"p1": {"c.md": support.card_text(card_id="c"), "a.txt": support.RAW_A}},
                               expectedHead="0" * 40)
        self.assertEqual(result["error"], "repo-changed")
        self.assertEqual(self.core.head(), head)

    def test_bad_kind_and_processor(self):
        _, result = self.page.job({"op": "run", "kind": "delete"})
        self.assertEqual(result["error"], "run-invalid")
        _, result = self.page.job({"op": "run", "kind": "raw", "processor": "other"})
        self.assertEqual(result["error"], "run-invalid")


class PageOpsTests(ChainCase):
    def setUp(self):
        super().setUp()
        self.page.run("raw", picks={"p1": {"a.txt": support.RAW_A, "b.txt": support.RAW_B}})
        self.page.jobs.clear()

    def test_skill_check_shapes(self):
        _, result = self.page.job({"op": "skill-check"}, picks={"s": {"SKILL.md": support.SKILL}})
        self.assertEqual((result["ok"], result["name"], result["tags"], result["sections"]),
                         (True, "example-instrument-specs", 2, 2))
        _, result = self.page.job({"op": "skill-check"}, picks={"s": {"SKILL.md": "---\nname: x\n\tbad\n---\n"}})
        self.assertEqual((result["ok"], result["name"], result["tags"]), (True, "x", 0))

    def test_index_hands_over_when_raw_is_not_staged(self):
        stage = ["kb.json", "skill/", "cards/", ".index/text/"]
        _, result = self.page.job({"op": "index", "expectedHead": self.core.head()}, stage=stage)
        self.assertEqual(result["next"]["stage"], ["kb.json", "skill/", "cards/", "raw/", ".index/", "selection.json"])
        following = result["next"]
        _, result = self.page.job(following["input"], stage=following["stage"])
        self.assertEqual(result["summary"]["builtFrom"], self.core.head())
        self.assertEqual(result["summary"]["cards"], 2)

    def test_index_continues_when_ocr_reaches_the_job_bound(self):
        # Regression: after a clone (no .index/), a KB with more scanned pages than one job may OCR failed with
        # index-unavailable. The index job now answers next and the following job continues the conversion.
        self.core.ocr = fixtures.default_ocr
        scan = fixtures.pdf([("image", None)] * 125)
        sha = hashlib.sha256(scan).hexdigest()
        card = support.card_text(card_id="x100-scan", sha=sha)
        summary = self.page.run("cards", picks={"p1": {"x100-scan.md": card, "scan.pdf": scan}})["summary"]
        self.assertEqual(summary["accepted"], 1)
        shutil.rmtree(self.core.repo / ".index")  # as after a clone: .index/ is not in Git
        self.page.jobs.clear()
        self.core.ocr_last_page = 0
        result = self.page.follow({"op": "index", "expectedHead": self.core.head()},
                                  stage=["kb.json", "skill/", "cards/", ".index/text/"])
        self.assertIn("summary", result, result)
        self.assertEqual(result["summary"]["builtFrom"], self.core.head())
        self.assertGreaterEqual(len(self.page.jobs), 3)  # hand-over for raw/, then two conversion jobs
        text = (self.core.repo / ".index" / "text" / (sha + ".txt")).read_text(encoding="utf-8")
        self.assertEqual(text.count("[OCR:"), 125)

    def test_summary(self):
        _, result = self.page.job({"op": "summary"}, stage=[".index/summary.json"])
        self.assertEqual(result, {"cards": 2, "raw": 2, "builtFrom": self.core.head()})
        _, result = self.page.job({"op": "summary"}, stage=[])
        self.assertEqual(result["error"], "index-unavailable")

    def test_browse(self):
        _, result = self.page.job({"op": "browse", "tags": {}, "title": "", "cursor": None, "head": self.core.head()},
                                  stage=[".index/"])
        self.assertEqual(result["builtFrom"], self.core.head())
        self.assertEqual(result["skill"], {"name": "example-instrument-specs"})
        self.assertEqual(result["counts"], {"cards": 2, "raw": 2})
        topic = next(item for item in result["vocabulary"] if item["name"] == "topic")
        self.assertEqual(topic["values"][:2], [{"value": "calibration", "count": 2}, {"value": "interface", "count": 0}])
        product = next(item for item in result["vocabulary"] if item["name"] == "product")
        self.assertEqual(product["values"], [{"value": "X100", "count": 2}])
        self.assertEqual(len(result["cards"]), 2)
        self.assertEqual(set(result["cards"][0]), {"id", "title", "tags"})
        self.assertIsNone(result["next"])
        self.assertNotIn("stale", result)
        _, result = self.page.job({"op": "browse", "tags": {"topic": ["interface"]}}, stage=[".index/"])
        self.assertEqual(result["cards"], [])

    def test_card(self):
        card_id = "gen-" + support.SHA_A[:8]
        _, result = self.page.job({"op": "card", "id": card_id}, stage=[".index/"])
        self.assertEqual((result["id"], result["origin"]), (card_id, "skill"))
        self.assertEqual(result["tags"], {"product": ["X100"], "topic": ["calibration"]})
        self.assertEqual([item["name"] for item in result["sections"]], ["Summary", "Evidence", "Specifications"])
        self.assertEqual(result["raw"][0]["sha256"], support.SHA_A)
        self.assertEqual(result["raw"][0]["locator"], "p. 12")
        _, result = self.page.job({"op": "card", "id": "nope"}, stage=[".index/"])
        self.assertEqual(result["error"], "card-not-found")


if __name__ == "__main__":
    unittest.main()
