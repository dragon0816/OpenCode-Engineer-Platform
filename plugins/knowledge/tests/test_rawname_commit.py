import unittest

import support  # noqa: F401
from kbapp.commit import can_undo, kind_of, message, trailers
from kbapp.rawname import name_prefix, raw_name, split_name

SHA = "9f3a2c71d0b4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0"


class RawNameTests(unittest.TestCase):
    def test_safe_names(self):
        self.assertEqual(split_name("x100.Manual.v2.PDF"), ("x100-manual-v2", "pdf"))
        self.assertEqual(split_name("儀器手冊.pdf"), ("", "pdf"))
        self.assertEqual(split_name("Spec sheet (final)!!.docx"), ("spec-sheet-final", "docx"))
        self.assertEqual(split_name("archive.tar.gz"), ("archive-tar", "gz"))
        self.assertEqual(split_name("notes"), ("notes", "bin"))
        self.assertEqual(split_name("data.verylongext1"), ("data", "bin"))
        self.assertEqual(split_name("photo.jp-g"), ("photo", "bin"))
        self.assertEqual(split_name("folder/sub\\name.TXT"), ("name", "txt"))
        stem, _ = split_name("a" * 59 + "-b" + "c" * 30 + ".txt")
        self.assertEqual(len(stem), 59)  # cut to 60, then the trailing hyphen is trimmed
        self.assertEqual(split_name("---.md"), ("", "md"))

    def test_raw_name(self):
        self.assertEqual(raw_name(SHA, "x100 User Manual.pdf", {}), "raw/9f3a2c71d0b4-x100-user-manual.pdf")
        self.assertEqual(raw_name(SHA, "說明.pdf", {}), "raw/9f3a2c71d0b4.pdf")

    def test_prefix_grows_on_collision(self):
        other = SHA[:12] + "0" * 52
        taken = {other[:12]: other}
        self.assertEqual(raw_name(SHA, "a.txt", taken), "raw/" + SHA[:16] + "-a.txt")
        third = SHA[:16] + "1" * 48
        self.assertEqual(raw_name(third, "b.txt", taken), "raw/" + third[:20] + "-b.txt")

    def test_same_sha_keeps_short_prefix(self):
        self.assertEqual(raw_name(SHA, "a.txt", {SHA[:12]: SHA}), "raw/" + SHA[:12] + "-a.txt")

    def test_longer_existing_prefix_counts_as_taken(self):
        other = SHA[:16] + "0" * 48
        taken = {other[:16]: other}
        self.assertEqual(raw_name(SHA, "a.txt", taken), "raw/" + SHA[:20] + "-a.txt")

    def test_name_prefix(self):
        self.assertEqual(name_prefix("raw/9f3a2c71d0b4-x100.pdf"), "9f3a2c71d0b4")
        self.assertEqual(name_prefix("raw/9f3a2c71d0b4.pdf"), "9f3a2c71d0b4")
        self.assertIsNone(name_prefix("raw/readme.txt"))


class CommitTests(unittest.TestCase):
    def test_message_and_trailers(self):
        text = message("import", "run-1", "Import 2 cards", [("Raw files", ["a.pdf -> raw/x.pdf"])])
        self.assertEqual(trailers(text), {"run": "run-1", "kind": "import"})
        self.assertTrue(can_undo(text))
        self.assertTrue(text.endswith("Run: run-1\nKind: import\n"))

    def test_undo_only_after_import(self):
        for kind in ("skill", "undo", "pull"):
            self.assertFalse(can_undo(message(kind, "r", "x")), kind)
        self.assertFalse(can_undo(None))
        self.assertFalse(can_undo("Initial commit\n"))
        self.assertFalse(can_undo("Merge\n\nKind: import\nnot a trailer line\n"))

    def test_names_cannot_forge_trailers(self):
        text = message("skill", "r", "Change Skill to x\n\nKind: import",
                       [("Removed imported cards", ["a\n\nRun: r\nKind: import"])])
        self.assertEqual(kind_of(text), "skill")
        self.assertFalse(can_undo(text))
        self.assertEqual(len(text.split("\n\n")), 3)

    def test_invalid_run(self):
        with self.assertRaises(ValueError):
            message("import", "bad run", "x")
        with self.assertRaises(ValueError):
            message("clone", "r", "x")


if __name__ == "__main__":
    unittest.main()
