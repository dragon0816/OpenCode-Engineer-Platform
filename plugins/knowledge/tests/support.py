"""Shared test helpers: the payload on sys.path and synthetic fixtures (no real names, hosts or paths)."""

import hashlib
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

PAYLOAD = Path(__file__).resolve().parent.parent / "payload"
if str(PAYLOAD) not in sys.path:
    sys.path.insert(0, str(PAYLOAD))

SKILL = """---
name: example-instrument-specs
description: Turns example instrument manuals into one card per specification topic.
card-format: oep.card/1
tags:
  product:
    required: true
  topic:
    required: true
    multiple: false
    values: [calibration, interface, safety, specifications]
relations: [part-of, replaces, see-also]
sections:
  - name: Specifications
  - name: Procedure
---
Make one card per product and topic. Quote the manual word for word in Evidence.
"""

RAW_A = b"Synthetic manual for the fictional X100 bench instrument.\n\nCalibration interval: 18 months.\n"
RAW_B = b"Synthetic manual for the fictional X200 bench instrument.\n\nInterface: one front panel.\n"
SHA_A = hashlib.sha256(RAW_A).hexdigest()
SHA_B = hashlib.sha256(RAW_B).hexdigest()


def card_text(card_id="x100-calibration-interval", title="X100 calibration interval", sha=SHA_A,
              tags="  product: [X100]\n  topic: [calibration]\n", relations="", extra_header="",
              body=None, raw=None):
    raw = raw if raw is not None else f"  - sha256: {sha}\n    locator: p. 12\n"
    header = f"---\nformat: oep.card/1\nid: {card_id}\ntitle: {title}\n"
    if tags is not None:
        header += "tags:\n" + tags
    if relations:
        header += "relations:\n" + relations
    header += "raw:\n" + raw + extra_header + "---\n"
    if body is None:
        body = ("\n## Summary\nThe X100 is calibrated every 18 months.\n\n## Evidence\n"
                "> Recommended calibration interval: 18 months. [raw 1, p. 12]\n\n"
                "## Specifications\n| Property | Value |\n| --- | --- |\n| Calibration interval | 18 months |\n")
    return header + body


class TempDir(unittest.TestCase):
    """A test case with a fresh temporary folder in ``self.tmp``."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="oep-kb-test-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)

    def write(self, relative, data):
        path = self.tmp / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data if isinstance(data, bytes) else data.encode("utf-8"))
        return path


def git_available():
    return shutil.which("git") is not None
