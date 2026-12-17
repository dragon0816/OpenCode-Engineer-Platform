"""Knowledge pipeline worker (oep.knowledge.worker). See kbapp/dispatch.py for the operations."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from kbapp.dispatch import handle  # noqa: E402


def run(request):
    return handle(request)
