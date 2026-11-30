"""Shared fakes for the gateway unit tests: a temporary home and fake tokens.

Token and key values are built at run time so no credential-shaped literal is
in the repository.
"""

from __future__ import annotations

import base64
import json
import os
import shutil
import tempfile
import time
import unittest
from pathlib import Path

from oep_gateway.config import GatewayModel, GatewayPaths, GatewaySettings

ROOT = Path(__file__).resolve().parents[3]


def scratch() -> Path:
    base = ROOT / ".phase0" / "tmp"
    base.mkdir(parents=True, exist_ok=True)
    return Path(tempfile.mkdtemp(prefix="gw-", dir=base))


def fake_jwt(seconds_left: float) -> str:
    def part(data: dict[str, object]) -> str:
        return base64.urlsafe_b64encode(json.dumps(data).encode()).decode().rstrip("=")

    return ".".join([part({"alg": "none"}), part({"exp": int(time.time() + seconds_left)}), "signature"])


def settings(**changes: object) -> GatewaySettings:
    values: dict[str, object] = {
        "upstream": "https://llm.example.com/api",
        "models": (GatewayModel("model-a", "upstream-a"), GatewayModel("model-b", "model-b")),
        "default_model": "model-a",
    }
    values.update(changes)
    return GatewaySettings(**values)  # type: ignore[arg-type]


class HomeCase(unittest.TestCase):
    def setUp(self) -> None:
        self.home = scratch()
        self.paths = GatewayPaths(self.home)

    def tearDown(self) -> None:
        shutil.rmtree(self.home, ignore_errors=True)

    def read(self, path: Path) -> str:
        return path.read_text(encoding="utf-8") if path.exists() else ""

    def everything(self) -> str:
        texts = []
        for folder, _dirs, files in os.walk(self.home):
            for name in files:
                if name.startswith("gateway.env"):
                    continue
                texts.append(Path(folder, name).read_text(encoding="utf-8", errors="replace"))
        return "\n".join(texts)
