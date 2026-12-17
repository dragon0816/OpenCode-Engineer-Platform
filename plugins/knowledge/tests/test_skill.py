import unittest

import support
from kbapp.reasons import Refusal
from kbapp.skill import check_skill, parse_skill


def skill_with(header_lines):
    return "---\nname: s\ncard-format: oep.card/1\n" + header_lines + "---\nInstructions.\n"


class SkillTests(unittest.TestCase):
    def refused(self, text, code):
        with self.assertRaises(Refusal) as caught:
            parse_skill(text)
        self.assertEqual(caught.exception.reason["code"], code, caught.exception.reason)

    def test_example_skill(self):
        skill = parse_skill(support.SKILL)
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

    def test_refusals(self):
        self.refused("---\ncard-format: oep.card/1\n---\n", "skill-name")
        self.refused("---\nname: s\n---\n", "skill-card-format")
        self.refused("---\nname: s\ncard-format: oep.card/2\n---\n", "skill-card-format")
        self.refused(skill_with("section:\n  - name: X\n"), "skill-unknown-key")
        self.refused(skill_with("tags:\n  Product:\n"), "skill-tag-name")
        self.refused(skill_with("tags:\n  9tag:\n"), "skill-tag-name")
        self.refused(skill_with("tags:\n  " + "a" * 41 + ":\n"), "skill-tag-name")
        self.refused(skill_with("tags:\n  a:\n    required: yes\n"), "skill-tag-boolean")
        self.refused(skill_with("tags:\n  a:\n    required: \"true\"\n"), "skill-tag-boolean")
        self.refused(skill_with("tags:\n  a:\n    closed: true\n"), "skill-tag-option")
        self.refused(skill_with("tags:\n  a:\n    values: [x, x]\n"), "skill-tag-values")
        self.refused(skill_with("tags:\n  a:\n    values: []\n"), "skill-tag-values")
        self.refused(skill_with("tags: [a]\n"), "skill-tags")
        self.refused(skill_with("relations: [Part-of]\n"), "skill-relation")
        self.refused(skill_with("relations: [a, a]\n"), "skill-relation")
        self.refused(skill_with("relations: x\n"), "skill-relations")
        self.refused(skill_with("sections:\n  - name: Summary\n"), "skill-section")
        self.refused(skill_with("sections:\n  - name: evidence\n"), "skill-section")
        self.refused(skill_with("sections:\n  - name: A\n  - name: A\n"), "skill-section")
        self.refused(skill_with("sections:\n  - name: " + "x" * 61 + "\n"), "skill-section")
        self.refused(skill_with("sections:\n  - name: A\n    hidden: true\n"), "skill-section-option")
        self.refused(skill_with("sections: [A]\n"), "skill-sections")
        self.refused(skill_with("tags:\n  a: {}\n"), "header-unsupported")

    def test_common_agent_skill_keys_are_ignored(self):
        skill = parse_skill(skill_with("license: MIT\nallowed-tools: [Read]\n"))
        self.assertEqual(skill.name, "s")

    def test_check_skill_reports_reason(self):
        result = check_skill("no header")
        self.assertFalse(result["ok"])
        self.assertEqual(result["reason"]["code"], "header-missing")
        self.assertIn("zh-TW", result["reason"])


if __name__ == "__main__":
    unittest.main()
