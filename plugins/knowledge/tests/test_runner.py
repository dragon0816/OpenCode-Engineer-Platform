import json
import re
import unittest

import support
from fakecore import FakeCore
from kbapp.convertjob import run_convert
from kbapp.host import Budget, HostError
from kbapp.header import parse_document
from kbapp.place import init, place
from kbapp.runner import CARD_MARK, halve, parse_cards, prepare_helper, run_generate, split_parts


def model_card(sha, chunk, number):
    first = chunk.strip().split("\n")[0][:80].replace("[", "(").replace("]", ")")
    return (f"{CARD_MARK}\n---\nformat: oep.card/1\nid: card-{sha[:6]}-{number}\ntitle: Card {number}\n"
            f"tags:\n  product: [X100]\n  topic: [calibration]\nraw:\n  - sha256: {sha}\n---\n\n"
            f"## Summary\nSummary {number}.\n\n## Evidence\n> {first} [raw 1]\n")


class FakeModel:
    """Answers one card per chunk; ``context-too-long`` (or finish: length) when the chunk exceeds ``limit``."""

    def __init__(self, limit, mode="error", fail=None):
        self.limit = limit
        self.mode = mode
        self.fail = fail
        self.chunks = []

    def __call__(self, system, user):
        sha = re.search(r"SHA-256: ([0-9a-f]{64})", user).group(1)
        chunk = user.split("\n\n", 1)[1]
        if self.fail:
            raise HostError(self.fail)
        if len(chunk) > self.limit:
            if self.mode == "error":
                raise HostError("context-too-long")
            return {"content": "", "finish": "length"}
        self.chunks.append((sha, chunk))
        return {"content": model_card(sha, chunk, len(self.chunks)), "finish": "stop"}


class UnitTests(unittest.TestCase):
    def test_halve_at_the_paragraph_nearest_the_middle(self):
        text = "aaaa\n\nbbbb\n\ncccc\n\ndddd"
        self.assertEqual(text[:halve(text, 0, len(text))], "aaaa\n\nbbbb\n\n")
        self.assertIsNone(halve("one long paragraph\nwith lines", 0, 29))
        self.assertIsNone(halve("x" * 10, 2, 8))

    def test_parse_cards(self):
        content = ("Intro text ignored\n" + CARD_MARK + "\n```markdown\n---\nid: \"a-1\"\n---\nbody\n```\n" +
                   CARD_MARK + "\n---\nid: Bad Id\n---\n" + CARD_MARK + "\n\n")
        cards = parse_cards(content)
        self.assertEqual([name for name, _ in cards], ["a-1.md", "card-2.md"])
        self.assertTrue(cards[0][1].startswith("---\nid: \"a-1\""))

    def test_parse_cards_reserved_id_falls_back(self):
        # Regression: a card id such as con became the file con.md, which Windows opens as a device.
        content = CARD_MARK + "NL---NLid: conNL---NLbodyNL" + CARD_MARK + "NL---NLid: lpt0NL---NL"
        cards = parse_cards(content.replace("NL", "\n"))
        self.assertEqual([name for name, _ in cards], ["card-1.md", "card-2.md"])
        from kbapp.card import check_card
        from kbapp.skill import parse_skill
        card, reasons = check_card(support.card_text(card_id="con").encode("utf-8"), "card-1.md",
                                   parse_skill(support.SKILL.encode("utf-8")), {support.SHA_A})
        self.assertIsNone(card)
        self.assertEqual(reasons[0]["code"], "card-id-reserved")

    def test_split_parts(self):
        text = "\n\n".join(("paragraph %d " % n) * 20 for n in range(10))
        parts = split_parts(text, 1024)
        self.assertEqual("".join(parts), text)
        self.assertTrue(all(len(part.encode("utf-8")) <= 1024 for part in parts))
        self.assertTrue(all(part.endswith("\n\n") for part in parts[:-1]))
        long_paragraph = "字" * 1000
        parts = split_parts(long_paragraph, 1024)
        self.assertEqual("".join(parts), long_paragraph)
        self.assertTrue(all(len(part.encode("utf-8")) <= 1024 for part in parts))


@unittest.skipUnless(support.git_available(), "Git is needed for the fake repository")
class GenerateTests(support.TempDir):
    def setUp(self):
        super().setUp()
        self.core = FakeCore(self.tmp)
        job = self.core.job(stage=(), picks={"skill": {"SKILL.md": support.SKILL}})
        init(job, self.core.host(), {"run": "init", "skill": "skill", "id": "example-kb", "title": "T", "head": None})

    def convert(self, files):
        job = self.core.job(stage=(), picks={"p": files})
        result = run_convert(job, self.core.host(), {"run": "r", "picks": ["p"]})
        self.assertTrue(result["done"], result)
        return self.core.keep_output(job, "conv-%d" % self.core.jobs)

    def generate(self, conversions, model, previous=None, budget=None, name=None):
        self.core.generate = model
        outputs = {"c": conversions}
        if previous:
            outputs["prev"] = previous
        job = self.core.job(outputs=outputs)
        request = {"run": "r", "conversions": ["c"]}
        if previous:
            request["previous"] = "prev"
        result = run_generate(job, self.core.host(budget), request)
        return result, self.core.keep_output(job, name or "gen-%d" % self.core.jobs)

    def test_small_text_one_call(self):
        conversions = self.convert({"a.txt": support.RAW_A})
        model = FakeModel(limit=10_000)
        result, out = self.generate(conversions, model)
        self.assertTrue(result["done"])
        self.assertEqual(len(model.chunks), 1)
        self.assertEqual(result["cards"], 1)
        system = [params["system"] for method, params in self.core.calls if method == "models.generate"][-1]
        self.assertIn("# Skill", system)
        self.assertIn("example-instrument-specs", system)

    def test_context_too_long_halves_at_paragraphs(self):
        text = "\n\n".join(f"Paragraph {n}: synthetic calibration text." for n in range(8)).encode("utf-8")
        conversions = self.convert({"long.txt": text})
        for mode in ("error", "length"):
            model = FakeModel(limit=60, mode=mode)
            result, _ = self.generate(conversions, model)
            self.assertTrue(result["done"], result)
            self.assertEqual(len(model.chunks), 8)  # down to single paragraphs, in order
            self.assertEqual("".join(chunk for _, chunk in model.chunks).rstrip("\n"), text.decode("utf-8"))
            self.assertTrue(all(len(chunk) <= 60 for _, chunk in model.chunks))

    def test_single_paragraph_too_long_rejects_the_file(self):
        long_text = ("One very long synthetic paragraph " * 20).encode("utf-8")
        conversions = self.convert({"long.txt": long_text, "a.txt": support.RAW_A})
        model = FakeModel(limit=200)
        result, out = self.generate(conversions, model)
        self.assertTrue(result["done"])
        self.assertEqual([item["reason"]["code"] for item in result["rejected"]], ["raw-paragraph"])
        self.assertEqual(result["rejected"][0]["name"], "long.txt")
        self.assertEqual(result["cards"], 1)  # only a.txt's card remains

    def test_model_unavailable_rejects_with_reason(self):
        conversions = self.convert({"a.txt": support.RAW_A})
        result, _ = self.generate(conversions, FakeModel(limit=1000, fail="model-unavailable"))
        self.assertEqual(result["rejected"][0]["reason"]["code"], "raw-model")
        self.assertIn("model-unavailable", result["rejected"][0]["reason"]["en"])

    def test_resume_across_jobs(self):
        files = {f"f{n}.txt": f"Synthetic file {n}.\n\nSecond paragraph {n}.".encode("utf-8") for n in range(6)}
        conversions = self.convert(files)
        model = FakeModel(limit=10_000)
        first, out1 = self.generate(conversions, model, budget=Budget(max_calls=12, reserve_calls=8))
        self.assertFalse(first["done"])
        self.assertGreater(first["remaining"], 0)
        second, out2 = self.generate(conversions, model, previous=out1)
        self.assertTrue(second["done"])
        self.assertEqual(len(model.chunks), 6)  # no file processed twice
        self.assertEqual(second["cards"], 6)
        state = json.loads((out2 / "generate.json").read_text(encoding="utf-8"))
        self.assertEqual(len(state["done"]), 6)

    def test_path_one_end_to_end(self):
        conversions = self.convert({"manual.txt": support.RAW_A})
        result, cards = self.generate(conversions, FakeModel(limit=10_000))
        job = self.core.job(picks={"raw": {"manual.txt": support.RAW_A}}, outputs={"cards": cards, "conv": conversions})
        placed = place(job, self.core.host(), {"run": "r", "kind": "import", "path": "skill", "picks": ["raw"],
                                               "cards": ["cards"], "conversions": ["conv"], "head": self.core.head()})
        self.assertTrue(placed["committed"], placed)
        self.assertEqual(len(placed["accepted"]), 1)
        card_file = next((self.core.repo / "cards").iterdir())
        header, _, _ = parse_document(card_file.read_bytes())
        self.assertEqual(header["origin"], "skill")
        self.assertTrue((self.core.repo / ".index" / "text" / (support.SHA_A + ".txt")).is_file())

    def test_prepare_helper(self):
        text = "\n\n".join(" ".join(["synthetic paragraph %d" % n] * 30) for n in range(10)).encode("utf-8")
        conversions = self.convert({"big.txt": text})
        job = self.core.job(outputs={"c": conversions})
        result = prepare_helper(job, self.core.host(), {"run": "r", "conversions": ["c"], "partBytes": 2048})
        self.assertIn("input file `SKILL.md`", result["prompt"])
        self.assertNotIn("Make one card per product", result["prompt"])  # the Skill travels as a staged input
        self.assertEqual((job.out_files / "SKILL.md").read_text(encoding="utf-8"), support.SKILL)
        self.assertGreater(len(result["runs"]), 1)
        joined = ""
        for run in result["runs"]:
            part = (job.out_files / run["input"]).read_text(encoding="utf-8")
            self.assertTrue(part.startswith("Raw file SHA-256: "))
            joined += part.split("\n\n", 1)[1]
        self.assertEqual(joined.rstrip("\n"), text.decode("utf-8"))


if __name__ == "__main__":
    unittest.main()
