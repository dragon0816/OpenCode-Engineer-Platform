import unittest

import support
from kbapp.card import check_card, split_sections
from kbapp.header import parse_document
from kbapp.skill import parse_skill

SKILL = parse_skill(support.SKILL)
KNOWN = {support.SHA_A, support.SHA_B}
ID = "x100-calibration-interval"


def check(text, file_name=ID + ".md", skill=SKILL, known=KNOWN):
    return check_card(text.encode("utf-8"), file_name, skill, known)


class CardTests(unittest.TestCase):
    def codes(self, text, **kwargs):
        card, reasons = check(text, **kwargs)
        self.assertIsNone(card)
        return [r["code"] for r in reasons]

    def assertRejects(self, text, code, **kwargs):
        self.assertIn(code, self.codes(text, **kwargs))

    def test_valid_card(self):
        card, reasons = check(support.card_text())
        self.assertEqual(reasons, [])
        self.assertEqual(card.id, ID)
        self.assertEqual(card.tags, {"product": ["X100"], "topic": ["calibration"]})
        self.assertEqual(card.raw, [{"sha256": support.SHA_A, "locator": "p. 12"}])
        self.assertEqual([name for name, _ in card.sections], ["Summary", "Evidence", "Specifications"])
        self.assertEqual(card.summary, "The X100 is calibrated every 18 months.")

    def test_render_writes_origin_and_path_and_ignores_input(self):
        text = support.card_text(raw=f"  - sha256: {support.SHA_A}\n    path: elsewhere/a.pdf\n    locator: p. 12\n",
                                 extra_header="origin: skill\n")
        card, reasons = check(text)
        self.assertEqual(reasons, [])
        rendered = card.render("import", {support.SHA_A: "raw/abc.txt"})
        header, body, _ = parse_document(rendered)
        self.assertEqual(header["origin"], "import")
        self.assertEqual(header["raw"], [{"sha256": support.SHA_A, "path": "raw/abc.txt", "locator": "p. 12"}])
        self.assertTrue(body.startswith("\n## Summary"))
        again, reasons = check(rendered)
        self.assertEqual(reasons, [])

    def test_format(self):
        self.assertRejects(support.card_text().replace("oep.card/1", "oep.card/2"), "card-format")

    def test_unknown_key(self):
        self.assertRejects(support.card_text(extra_header="status: draft\n"), "card-unknown-key")

    def test_id_rules(self):
        self.assertRejects(support.card_text(card_id="X100"), "card-id", file_name="X100.md")
        self.assertRejects(support.card_text(card_id="x100--a"), "card-id", file_name="x100--a.md")
        self.assertRejects(support.card_text(card_id="-x100"), "card-id", file_name="-x100.md")
        long_id = "a" * 81
        self.assertRejects(support.card_text(card_id=long_id), "card-id", file_name=long_id + ".md")
        self.assertEqual(check(support.card_text(card_id="a" * 80), file_name="a" * 80 + ".md")[1], [])
        for reserved in ["con", "prn", "aux", "nul", "com0", "com1", "com9", "lpt0", "lpt1", "lpt9"]:
            self.assertRejects(support.card_text(card_id=reserved), "card-id-reserved", file_name=reserved + ".md")
        self.assertEqual(check(support.card_text(card_id="com10"), file_name="com10.md")[1], [])
        self.assertRejects(support.card_text(), "card-id-file", file_name="other.md")
        self.assertRejects(support.card_text(), "card-not-md", file_name=ID + ".txt")

    def test_title(self):
        self.assertRejects(support.card_text(title='""'), "card-title")
        self.assertRejects(support.card_text(title="x" * 201), "card-title")
        self.assertRejects(support.card_text(title='"two\\nlines"'), "card-title")
        self.assertEqual(check(support.card_text(title="x" * 200))[1], [])

    def test_tags(self):
        self.assertRejects(support.card_text(tags="  product: [X100]\n  topic: [calibration]\n  color: [red]\n"),
                           "card-tag-undeclared")
        self.assertRejects(support.card_text(tags="  product: X100\n  topic: [calibration]\n"), "card-tag-list")
        self.assertRejects(support.card_text(tags="  product: [X100, \"X100 \"]\n  topic: [calibration]\n"),
                           "card-tag-repeated")
        self.assertRejects(support.card_text(tags="  product: [\"\"]\n  topic: [calibration]\n"), "card-tag-value")
        self.assertRejects(support.card_text(tags="  product: [" + "x" * 101 + "]\n  topic: [calibration]\n"),
                           "card-tag-value")
        self.assertRejects(support.card_text(tags="  topic: [calibration]\n"), "card-tag-required")
        self.assertRejects(support.card_text(tags="  product: []\n  topic: [calibration]\n"), "card-tag-required")
        self.assertRejects(support.card_text(tags=None), "card-tag-required")
        self.assertRejects(support.card_text(tags="  product: [X100]\n  topic: [calibration, safety]\n"),
                           "card-tag-single")
        self.assertRejects(support.card_text(tags="  product: [X100]\n  topic: [color]\n"), "card-tag-closed")
        self.assertRejects(support.card_text(tags="  - product\n"), "card-tags-map")

    def test_tag_values_are_nfc_and_trimmed(self):
        decomposed = "Café"
        card, reasons = check(support.card_text(tags=f"  product: [\" {decomposed} \"]\n  topic: [calibration]\n"))
        self.assertEqual(reasons, [])
        self.assertEqual(card.tags["product"], ["Café"])
        self.assertRejects(support.card_text(tags=f"  product: [{decomposed}, Café]\n  topic: [calibration]\n"),
                           "card-tag-repeated")

    def test_relations(self):
        ok = "  - type: part-of\n    card: x100-overview\n"
        card, reasons = check(support.card_text(relations=ok))
        self.assertEqual(reasons, [])
        self.assertEqual(card.relations, [("part-of", "x100-overview")])
        self.assertRejects(support.card_text(relations="  - type: owns\n    card: x100-overview\n"),
                           "card-relation-type")
        self.assertRejects(support.card_text(relations=f"  - type: part-of\n    card: {ID}\n"), "card-relation-card")
        self.assertRejects(support.card_text(relations="  - type: part-of\n    card: Not An Id\n"), "card-relation-card")
        self.assertRejects(support.card_text(relations=ok + ok), "card-relation-duplicate")
        self.assertRejects(support.card_text(relations="  - type: part-of\n"), "card-relations")
        self.assertRejects(support.card_text(relations="  - x100-overview\n"), "card-relations")
        both = ok + "  - type: see-also\n    card: x100-overview\n"
        self.assertEqual(check(support.card_text(relations=both))[1], [])

    def test_raw(self):
        self.assertRejects(support.card_text(raw="  []\n").replace("raw:\n  []\n", "raw: []\n"), "card-raw")
        self.assertRejects(support.card_text(raw="  - sha256: " + support.SHA_A.upper() + "\n"), "card-raw-sha")
        self.assertRejects(support.card_text(raw="  - sha256: abc\n"), "card-raw-sha")
        missing = "f" * 64
        codes = self.codes(support.card_text(raw=f"  - sha256: {missing}\n"))
        self.assertIn("card-raw-missing", codes)
        self.assertRejects(support.card_text(raw=f"  - sha256: {support.SHA_A}\n    locator: \"{'x' * 101}\"\n"),
                           "card-raw-locator")
        self.assertRejects(support.card_text(raw=f"  - sha256: {support.SHA_A}\n    size: \"3\"\n"), "card-raw-key")
        self.assertRejects(support.card_text(raw="  - locator: p. 1\n"), "card-raw")

    def test_raw_missing_reason_names_the_hash(self):
        _, reasons = check(support.card_text(raw="  - sha256: " + "9f3a" * 16 + "\n"))
        missing = [r for r in reasons if r["code"] == "card-raw-missing"][0]
        self.assertIn("9f3a9f3a9f3a", missing["zh-TW"])

    def test_sections(self):
        body_ok = "\n## Summary\nS.\n\n## Evidence\n> Q. [raw 1]\n"
        self.assertEqual(check(support.card_text(body=body_ok))[1], [])
        self.assertRejects(support.card_text(body="Intro\n" + body_ok), "card-before-sections")
        self.assertRejects(support.card_text(body="\n## Evidence\n> Q. [raw 1]\n"), "card-section-missing")
        self.assertRejects(support.card_text(body="\n## Summary\nS.\n"), "card-section-missing")
        self.assertRejects(support.card_text(body=body_ok + "\n## Notes\nx\n"), "card-section-undeclared")
        self.assertRejects(support.card_text(body=body_ok + "\n## Summary\nagain\n"), "card-section-repeated")
        self.assertRejects(support.card_text(body="\n## Evidence\n> Q. [raw 1]\n\n## Summary\nS.\n"),
                           "card-section-order")
        self.assertRejects(support.card_text(body=body_ok + "\n## Procedure\nx\n\n## Specifications\ny\n"),
                           "card-section-order")
        self.assertRejects(support.card_text(body="\n## Summary\n\n## Evidence\n> Q. [raw 1]\n"), "card-summary")
        self.assertRejects(support.card_text(body="\n## Summary\n" + "s" * 2001 + "\n## Evidence\n> Q. [raw 1]\n"),
                           "card-summary")

    def test_required_declared_section(self):
        skill = parse_skill(support.SKILL.replace("  - name: Procedure\n", "  - name: Procedure\n    required: true\n"))
        self.assertIn("card-section-missing", [r["code"] for r in check(support.card_text(), skill=skill)[1]])

    def test_deeper_headings_and_fences_are_content(self):
        body = ("\n## Summary\nS.\n### Detail\n```\n## Not a section\n```\n~~~~\n## Also not\n~~~\n## still inside\n~~~~\n"
                "## Evidence\n> Q. [raw 1]\n")
        card, reasons = check(support.card_text(body=body))
        self.assertEqual(reasons, [])
        self.assertEqual([name for name, _ in card.sections], ["Summary", "Evidence"])

    def test_evidence_rules(self):
        def body(evidence):
            return "\n## Summary\nS.\n\n## Evidence\n" + evidence

        self.assertRejects(support.card_text(body=body("\n")), "card-evidence-empty")
        self.assertRejects(support.card_text(body=body("Plain text. [raw 1]\n")), "card-evidence-text")
        self.assertRejects(support.card_text(body=body("> Quote without citation.\n")), "card-evidence-cite")
        self.assertRejects(support.card_text(body=body("> [raw 1] cite not at the end\n")), "card-evidence-cite")
        self.assertRejects(support.card_text(body=body("> Q. [raw 2]\n")), "card-evidence-range")
        self.assertRejects(support.card_text(body=body("> Q. [raw 0]\n")), "card-evidence-cite")
        two = (f"  - sha256: {support.SHA_A}\n  - sha256: {support.SHA_B}\n")
        self.assertEqual(check(support.card_text(raw=two, body=body("> A [raw 1]\n> B. [raw 2, p. 3]\n\n> C [raw 2]\n")))[1],
                         [])
        self.assertRejects(support.card_text(body=body("> A [raw 1]\n> B no cite\n")), "card-evidence-cite")
        self.assertRejects(support.card_text(body=body("> A [raw 1]\n\n```\ncode\n```\n")), "card-evidence-text")

    def test_header_errors_are_single_reasons(self):
        card, reasons = check("---\nid: {x}\n---\n")
        self.assertIsNone(card)
        self.assertEqual([r["code"] for r in reasons], ["header-unsupported"])

    def test_several_reasons_are_listed(self):
        codes = self.codes(support.card_text(title='""', tags="  topic: [color]\n"))
        self.assertIn("card-title", codes)
        self.assertIn("card-tag-required", codes)
        self.assertIn("card-tag-closed", codes)

    def test_split_sections_closing_hashes(self):
        _, sections = split_sections("## Summary ##\nx\n")
        self.assertEqual(sections[0][0], "Summary")



class ReservedNamesTests(unittest.TestCase):
    """One set of Windows device names: the worker's RESERVED_IDS equals core's reservedDevice."""

    def test_same_set_as_core(self):
        import re
        from pathlib import Path
        from kbapp.card import RESERVED_IDS, reserved_name
        source = (Path(__file__).resolve().parents[3] / "apps" / "adapter" / "src" / "agent-plugins" / "files.ts")
        match = re.search(r"export const reservedDevice = /(.+)/i;", source.read_text(encoding="utf-8"))
        self.assertIsNotNone(match, "core's reservedDevice is where the test expects it")
        core = re.compile(match.group(1), re.I)
        others = ["com10", "lpt", "conin", "console", "nul-1", "auxiliary", "x100", "com", "clock$"]
        for name in sorted(RESERVED_IDS) + others:
            for candidate in (name, name + ".md", name + " .md", name.upper() + ".tar.gz"):
                self.assertEqual(reserved_name(candidate), bool(core.match(candidate)), candidate)


if __name__ == "__main__":
    unittest.main()
