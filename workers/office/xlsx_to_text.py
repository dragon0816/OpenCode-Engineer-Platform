"""Compatibility entry point for the shared bounded Office readers."""

import runpy
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "plugins" / "bi-knowledge" / "payload"))

if __name__ == "__main__":
    runpy.run_module("office_reader", run_name="__main__")
else:
    from office_reader import *  # noqa: F403
