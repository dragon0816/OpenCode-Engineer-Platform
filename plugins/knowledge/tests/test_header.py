import unittest

import support  # noqa: F401  (puts the payload on sys.path)
from kbapp.header import Quoted, dump_header, needs_quotes, parse_document, parse_header
from kbapp.reasons import Refusal


def parse(text):
    return parse_header(text.split("\n"), 2)


class ParseTests(unittest.TestCase):
    def refused(self, text, code, line=None):
        with self.assertRaises(Refusal) as caught:
            parse(text)
        self.assertEqual(caught.exception.reason["code"], code, caught.exception.reason)
        if line is not None:
            self.assertEqual(caught.exception.reason["params"]["line"], str(line))
        return caught.exception.reason

    def test_block_mappings_lists_and_inline_lists(self):
        header = parse(
            "format: oep.card/1\n"
            "tags:\n"
            "  product: [X100, \"X 200\"]\n"
            "  topic: []\n"
            "relations:\n"
            "  - type: part-of\n"
            "    card: x100-overview\n"
            "plain:\n"
            "  - a\n"
            "  - \"b # not a comment\"\n"
            "# a comment line\n"
            "note: value # trailing comment\n")
        self.assertEqual(header["format"], "oep.card/1")
        self.assertEqual(header["tags"], {"product": ["X100", "X 200"], "topic": []})
        self.assertEqual(header["relations"], [{"type": "part-of", "card": "x100-overview"}])
        self.assertEqual(header["plain"], ["a", "b # not a comment"])
        self.assertEqual(header["note"], "value")

    def test_every_value_is_a_string(self):
        header = parse("a: no\nb: 18\nc: true\nd: null\ne: ~\nf: [yes, off, 1.5]")
        self.assertEqual(header, {"a": "no", "b": "18", "c": "true", "d": "null", "e": "~",
                                  "f": ["yes", "off", "1.5"]})

    def test_quoted_values_are_marked(self):
        header = parse('a: "true"\nb: true\nc: "line\\nbreak \\u00e9 \\"q\\""')
        self.assertIsInstance(header["a"], Quoted)
        self.assertNotIsInstance(header["b"], Quoted)
        self.assertEqual(header["c"], 'line\nbreak \u00e9 "q"')

    def test_hash_inside_plain_value_is_kept(self):
        self.assertEqual(parse("a: issue#12")["a"], "issue#12")

    def test_bare_key_is_none(self):
        self.assertEqual(parse("a:\nb: x"), {"a": None, "b": "x"})

    def test_refuses_tabs_with_line(self):
        self.refused("a: x\n\tb: y", "header-tab", 3)

    def test_refuses_odd_indentation(self):
        self.refused("a:\n   b: x", "header-indent", 3)

    def test_refuses_four_space_nesting(self):
        self.refused("a:\n    b: x", "header-indent", 3)

    def test_refuses_flow_mapping(self):
        reason = self.refused("a: {b: c}", "header-unsupported", 2)
        self.assertIn("flow mappings", reason["en"])

    def test_refuses_anchor_alias_tag(self):
        self.refused("a: &x value", "header-unsupported", 2)
        self.refused("a: *x", "header-unsupported", 2)
        self.refused("a: !str value", "header-unsupported", 2)

    def test_refuses_block_scalars_and_single_quotes(self):
        self.refused("a: |\n  text", "header-unsupported", 2)
        self.refused("a: >\n  text", "header-unsupported", 2)
        self.refused("a: 'x'", "header-unsupported", 2)

    def test_refuses_multi_line_plain_values(self):
        self.refused("a: first\n  second", "header-syntax", 3)

    def test_refuses_duplicate_keys(self):
        reason = self.refused("a: x\nb: y\na: z", "header-duplicate", 4)
        self.assertEqual(reason["params"]["key"], "a")

    def test_refuses_duplicate_keys_in_list_items(self):
        self.refused("r:\n  - type: a\n    type: b", "header-duplicate", 4)

    def test_refuses_colon_space_in_plain_value(self):
        self.refused("a: b: c", "header-syntax", 2)

    def test_refuses_nested_inline_lists(self):
        self.refused("a: [b, [c]]", "header-unsupported", 2)

    def test_refuses_unclosed_and_bad_inline_lists(self):
        self.refused("a: [b, c", "header-syntax", 2)
        self.refused("a: [b, ]", "header-syntax", 2)
        self.refused("a: [b c, d] x", "header-syntax", 2)

    def test_refuses_unclosed_quote_and_bad_escape(self):
        self.refused('a: "open', "header-syntax", 2)
        self.refused('a: "bad \\x41"', "header-syntax", 2)

    def test_refuses_list_at_key_indent(self):
        self.refused("a:\n- b", "header-syntax", 3)

    def test_refuses_value_and_nested_block(self):
        self.refused("a: x\n  b: y", "header-syntax", 3)

    def test_refuses_empty_list_item(self):
        self.refused("a:\n  -\n", "header-unsupported", 3)

    def test_refuses_top_level_list(self):
        self.refused("- a", "header-syntax", 2)

    def test_refuses_quoted_keys(self):
        self.refused('"a": x', "header-syntax", 2)

    def test_document_split_and_line_numbers(self):
        header, body, body_line = parse_document("\ufeff---\r\nid: x\r\n---\r\n\r\n## Summary\r\n")
        self.assertEqual(header, {"id": "x"})
        self.assertEqual(body, "\n## Summary\n")
        self.assertEqual(body_line, 4)
        with self.assertRaises(Refusal) as caught:
            parse_document("id: x\n")
        self.assertEqual(caught.exception.reason["code"], "header-missing")
        with self.assertRaises(Refusal) as caught:
            parse_document("---\nid: x\n")
        self.assertEqual(caught.exception.reason["code"], "header-unclosed")
        with self.assertRaises(Refusal) as caught:
            parse_document(b"---\nid: \xff\n---\n")
        self.assertEqual(caught.exception.reason["code"], "header-encoding")


class WriterTests(unittest.TestCase):
    def test_quotes_indicator_boolean_null_and_number_like_values(self):
        for value in ["", " lead", "trail ", "-x", "?x", ":x", ",x", "[x", "]x", "{x", "}x", "#x", "&x", "*x",
                      "!x", "|x", ">x", "'x", '"x', "%x", "@x", "`x", "a: b", "a #b", "yes", "No", "ON", "off",
                      "TRUE", "false", "null", "Null", "~", "y", "N", "18", "1.5", "0x1F", "1e3", ".inf", "2026-12-17",
                      "1:20", "end:"]:
            self.assertTrue(needs_quotes(value), value)
        for value in ["X100", "calibration", "p. 12", "issue#12", "a:b", "9f3a2c71d0b4", "x-100", "說明"]:
            self.assertFalse(needs_quotes(value), value)
        self.assertTrue(needs_quotes("a, b", flow=True))
        self.assertFalse(needs_quotes("a, b"))

    def test_round_trip(self):
        mapping = {
            "format": "oep.card/1",
            "id": "x100-calibration-interval",
            "title": "X100: calibration #1",
            "origin": "skill",
            "tags": {"product": ["X100", "no", "a, b", " spaced "], "topic": ["calibration"]},
            "relations": [{"type": "part-of", "card": "x100-overview"}],
            "raw": [{"sha256": "9f3a" * 16, "path": "raw/9f3a9f3a9f3a.pdf", "locator": "p. 12"},
                    {"sha256": "1234" * 16, "path": "raw/123412341234.txt"}],
            "about": 'quote " and \\ backslash\ttab',
            "empty": [],
        }
        text = dump_header(mapping)
        self.assertEqual(parse(text.rstrip("\n")), mapping)
        self.assertIn('  - sha256: "' + "1234" * 16 + '"', text)
        self.assertIn('title: "X100: calibration #1"', text)
        self.assertIn('product: [X100, "no", "a, b", " spaced "]', text)


if __name__ == "__main__":
    unittest.main()
