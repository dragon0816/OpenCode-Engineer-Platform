import unittest

import support
from kbapp.header import parse_document
from kbapp.skill import BUILTIN_NAME, builtin_bytes, check_skill, load_skill, parse_skill, skill_file


def skill_with(header_lines):
    return "---\nname: s\ncard-format: oep.card/1\n" + header_lines + "---\nInstructions.\n"


class SkillTests(unittest.TestCase):
    def test_example_skill(self):
        skill = parse_skill(support.SKILL)
        self.assertTrue(skill.exact)
        self.assertEqual(skill.name, "example-instrument-specs")
        self.assertEqual(list(skill.tags), ["product", "topic"])
        self.assertTrue(skill.tags["product"].required)
        self.assertTrue(skill.tags["product"].multiple)
        self.assertIsNone(skill.tags["product"].values)
        self.assertFalse(skill.tags["topic"].multiple)
        self.assertEqual(skill.tags["topic"].values, ["calibration", "interface", "safety", "specifications"])
        self.assertEqual(skill.relations, ["part-of", "replaces", "see-also"])
        self.assertEqual([s.name for s in skill.sections], ["Specifications", "Procedure"])
        self.assertFalse(skill.sections[0].required)
        self.assertTrue(skill.body.startswith("Make one card"))
        self.assertEqual(len(skill.sha256), 64)
        result = check_skill(support.SKILL)
        self.assertTrue(result["ok"])
        self.assertEqual(result["skill"]["counts"], {"tags": 2, "relations": 3, "sections": 2})

    def test_defaults(self):
        skill = parse_skill(skill_with("tags:\n  model:\n"))
        tag = skill.tags["model"]
        self.assertEqual((tag.required, tag.multiple, tag.values), (False, True, None))
        self.assertEqual(skill.relations, [])
        self.assertEqual(skill.sections, [])

    def test_section_required(self):
        skill = parse_skill(skill_with("sections:\n  - name: Procedure\n    required: true\n"))
        self.assertTrue(skill.sections[0].required)

    def test_common_agent_skill_keys_are_ignored(self):
        skill = parse_skill(skill_with("license: MIT\nallowed-tools: [Read]\n"))
        self.assertEqual(skill.name, "s")


class LenientSkillTests(unittest.TestCase):
    """Owner, 2026-12-18: any file the person picks is accepted; nothing about a Skill is refused."""

    def accepted(self, data, fallback="Fallback name"):
        skill, stored = load_skill(data, fallback)
        self.assertTrue(check_skill(data, fallback)["ok"])
        # What is stored always follows the contract, so helpers and the strict reader see the same Skill.
        again = parse_skill(stored)
        self.assertTrue(again.exact, stored)
        self.assertEqual((again.name, list(again.tags), again.relations, [s.name for s in again.sections]),
                         (skill.name, list(skill.tags), skill.relations, [s.name for s in skill.sections]))
        return skill, stored

    def test_no_header_is_all_instructions(self):
        text = "Extract the entities of each document.\n\nQuote the passages word for word.\n"
        skill, stored = self.accepted(text)
        self.assertFalse(skill.exact)
        self.assertEqual(skill.name, "Fallback name")
        self.assertEqual((skill.tags, skill.relations, skill.sections), ({}, [], []))
        self.assertEqual(skill.body, text.strip("\n"))
        header, body, _ = parse_document(stored)
        self.assertEqual(header, {"name": "Fallback name", "card-format": "oep.card/1"})
        self.assertEqual(body.strip("\n"), text.strip("\n"))

    def test_bom_crlf_and_leading_blank_lines(self):
        skill, _ = self.accepted("﻿\r\n\r\n---\r\nname: x\r\ncard-format: oep.card/1\r\n---\r\nDo it.\r\n")
        self.assertEqual((skill.name, skill.body), ("x", "Do it."))
        skill, _ = self.accepted(b"\xef\xbb\xbf\n---\nname: y\n---\nDo it.\n")
        self.assertEqual(skill.name, "y")

    def test_missing_card_format_and_name(self):
        skill, stored = self.accepted("---\ntags:\n  product:\n---\nBody.\n")
        self.assertEqual((skill.name, list(skill.tags), skill.body), ("Fallback name", ["product"], "Body."))
        self.assertIn(b"card-format: oep.card/1", stored)
        skill, _ = self.accepted("---\ndescription: d\n---\nBody.\n", fallback=None)
        self.assertEqual(skill.name, "Skill")

    def test_unknown_keys_and_bad_values_are_ignored(self):
        skill, _ = self.accepted(skill_with(
            "section:\n  - name: X\nwhen_to_use: always\n"
            "tags:\n  Product:\n  9tag:\n  ok:\n    required: yes\n    closed: true\n    values: [x, x]\n"
            "  single:\n    multiple: \"false\"\n    values: []\n"
            "relations: [Part-of, a, a, b]\n"
            "sections:\n  - name: Summary\n  - name: A\n  - name: A\n  - B\n  - name: " + "x" * 61 + "\n"
            "  - name: C\n    hidden: true\n    required: false\n"))
        self.assertEqual(skill.name, "s")
        self.assertEqual(list(skill.tags), ["ok", "single"])
        self.assertTrue(skill.tags["ok"].required)
        self.assertEqual(skill.tags["ok"].values, ["x"])
        self.assertFalse(skill.tags["single"].multiple)
        self.assertIsNone(skill.tags["single"].values)
        self.assertEqual(skill.relations, ["a", "b"])
        self.assertEqual([s.name for s in skill.sections], ["A", "B", "C"])
        self.assertEqual(skill.body, "Instructions.")
        skill, _ = self.accepted(skill_with("relations: x\nsections: [A]\ntags: [a]\n"))
        self.assertEqual((skill.relations, [s.name for s in skill.sections], skill.tags), (["x"], ["A"], {}))

    def test_malformed_header_keeps_what_parses_and_all_text(self):
        text = "---\nname: kept\ntags:\n  a: {}\n\tbad: tab\nrelations: [see-also]\n---\nThe instructions.\n"
        skill, _ = self.accepted(text)
        self.assertEqual((skill.name, skill.tags, skill.relations), ("kept", {}, ["see-also"]))
        self.assertIn("bad: tab", skill.body)
        self.assertIn("The instructions.", skill.body)

    def test_unclosed_header_is_all_instructions(self):
        skill, _ = self.accepted("---\nname: x\nDo this and that.\n")
        self.assertEqual(skill.name, "Fallback name")
        self.assertIn("Do this and that.", skill.body)

    def test_empty_file_is_the_built_in_skill(self):
        for data in ("", " \n\n", b"\xef\xbb\xbf\r\n"):
            skill, stored = self.accepted(data)
            self.assertEqual(skill.name, BUILTIN_NAME)
            self.assertEqual(stored, builtin_bytes())
            self.assertTrue(check_skill(data)["skill"]["builtin"])

    def test_built_in_skill_follows_the_contract(self):
        skill = parse_skill(builtin_bytes())
        self.assertTrue(skill.exact)
        self.assertEqual(skill.name, BUILTIN_NAME)

    def test_binary_and_non_utf8_files_are_accepted(self):
        skill, _ = self.accepted(bytes(range(256)))
        self.assertEqual(skill.name, "Fallback name")
        skill, _ = self.accepted("Résumé des règles.\n".encode("cp1252"))
        self.assertIn("sum", skill.body)

    def test_conforming_file_is_stored_unchanged(self):
        skill, stored = load_skill(support.SKILL, "Other")
        self.assertEqual(stored, support.SKILL.encode("utf-8"))
        self.assertEqual(skill.name, "example-instrument-specs")

    def test_written_header_quotes_values_that_need_it(self):
        skill = parse_skill("---\nname: \"yes: really\"\ntags:\n  topic:\n    values: [\"a, b\", \"true\", plain]\n"
                            "relations: [x]\ncard-format: oep.card/2\n---\nBody\n")
        self.assertFalse(skill.exact)
        again = parse_skill(skill_file(skill))
        self.assertTrue(again.exact)
        self.assertEqual(again.name, "yes: really")
        self.assertEqual(again.tags["topic"].values, ["a, b", "true", "plain"])


if __name__ == "__main__":
    unittest.main()
