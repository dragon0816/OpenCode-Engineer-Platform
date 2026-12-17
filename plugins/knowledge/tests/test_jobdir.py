"""Job folders deeper than Windows' 260-character path limit are still walked (the real job folder nests deep)."""

import os
import unittest

import support
from kbapp.jobdir import Job, long_path, walk_files

PREFIX = "\\\\?\\"


class LongPathTests(support.TempDir):
    @unittest.skipUnless(os.name == "nt", "the 260-character limit is Windows'")
    def test_a_deep_output_is_walked(self):
        job = Job(self.tmp / ("w" * 60))
        sha = "a" * 64
        folder = job.output("0" * 36) / "cards" / sha / "1"
        self.assertTrue(str(job.root).startswith(PREFIX))
        folder.mkdir(parents=True)
        card = folder / ("gen-" + "b" * 60 + ".md")
        card.write_bytes(b"card")
        self.assertGreater(len(str(card)) - len(PREFIX), 260)
        files, skipped = walk_files(job.output("0" * 36))
        self.assertEqual([relative for relative, _ in files], [f"cards/{sha}/1/gen-{'b' * 60}.md"])
        self.assertEqual(skipped, [])

    def test_long_path_keeps_prefixed_forms(self):
        prefixed = PREFIX + r"C:\example"
        self.assertEqual(str(long_path(prefixed)), prefixed)
        if os.name == "nt":
            self.assertEqual(str(long_path(r"C:\example")), prefixed)


if __name__ == "__main__":
    unittest.main()
