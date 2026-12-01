from __future__ import annotations

import json
import re
import unittest

from gateway.support import ROOT, HomeCase, settings
from oep_gateway import config
from oep_gateway.config import (
    GatewayConfigError,
    GatewayModel,
    GatewaySettings,
    find_secrets,
    init_home,
    load_settings,
    render_config,
    validate_config_text,
)


class SettingsValidation(unittest.TestCase):
    def test_no_default_upstream_or_models(self) -> None:
        empty = GatewaySettings()
        self.assertEqual(empty.upstream, "")
        self.assertEqual(empty.models, ())
        self.assertFalse(empty.configured)
        self.assertEqual(empty.problems(), ["no_upstream", "no_models"])
        self.assertFalse(hasattr(config, "DEFAULT_UPSTREAM"))
        self.assertFalse(hasattr(config, "DEFAULT_MODELS"))

    def test_missing_upstream_is_not_rendered(self) -> None:
        with self.assertRaises(GatewayConfigError):
            render_config(GatewaySettings(models=(GatewayModel("a", "a"),)))

    def test_upstream_must_be_https_without_credentials(self) -> None:
        for bad in ("http://llm.example.com/api", "ftp://llm.example.com", "@".join(["https://user:pw", "llm.example.com"]),
                    "https://llm.example.com/api?x=1", "https://llm.example.com/a b", "https://"):
            with self.subTest(bad=bad), self.assertRaises(GatewayConfigError):
                settings(upstream=bad)
        settings(upstream="http://127.0.0.1:9000/api")

    def test_model_rules(self) -> None:
        with self.assertRaises(GatewayConfigError):
            settings(models=(GatewayModel("a", "a"), GatewayModel("a", "b")))
        with self.assertRaises(GatewayConfigError):
            settings(default_model="missing")
        with self.assertRaises(GatewayConfigError):
            settings(models=(GatewayModel("bad name", "a"),), default_model="")
        with self.assertRaises(GatewayConfigError):
            settings(port=80)

    def test_from_json_rejects_wrong_types(self) -> None:
        for data in ({"port": "4000"}, {"allow_lan": "yes"}, {"models": "a"}, {"models": [{"upstream": "x"}]},
                     {"upstream": 5}):
            with self.subTest(data=data), self.assertRaises(GatewayConfigError):
                GatewaySettings.from_json(data)
        parsed = GatewaySettings.from_json({"upstream": "https://llm.example.com", "models": [{"name": "m"}]})
        self.assertEqual(parsed.default_model, "m")
        self.assertEqual(parsed.models[0].upstream, "m")

    def test_package_carries_no_internal_service_default(self) -> None:
        package = ROOT / "workers" / "python" / "oep_gateway"
        for path in package.glob("*.py"):
            text = path.read_text(encoding="utf-8")
            with self.subTest(path=path.name):
                self.assertNotRegex(text, r"https://(?!raw\.githubusercontent\.com)[A-Za-z0-9.-]+\.[A-Za-z]")


class Rendering(HomeCase):
    def test_rendered_yaml_has_no_secret_values(self) -> None:
        text = render_config(settings())
        self.assertEqual(validate_config_text(text), [])
        self.assertEqual(find_secrets(text), [])
        self.assertIn("model: hosted_vllm/upstream-a", text)
        self.assertNotIn("openai/", text.replace("NOT openai/", "").replace("for openai/", ""))
        self.assertIn("api_key: os.environ/OEP_GATEWAY_UPSTREAM_TOKEN", text)
        self.assertIn("master_key: null", text)
        lan = render_config(settings(allow_lan=True))
        self.assertEqual(validate_config_text(lan, allow_lan=True), [])
        self.assertIn("master_key: os.environ/LITELLM_MASTER_KEY", lan)
        self.assertTrue(validate_config_text(text, allow_lan=True))
        self.assertIn("use_chat_completions_url_for_anthropic_messages: true", text)
        self.assertIn("drop_params: true", text)

    def test_literal_secret_is_reported(self) -> None:
        text = render_config(settings()).replace(
            "api_key: os.environ/OEP_GATEWAY_UPSTREAM_TOKEN", "api_key: " + "sk" + "-" + "x" * 12, 1)
        self.assertTrue(any("credential" in problem for problem in validate_config_text(text)))
        self.assertTrue(validate_config_text(text.replace("hosted_vllm/", "openai/", 1)))

    def test_init_keeps_existing_settings_and_writes_given_ones(self) -> None:
        written = init_home(self.paths)
        self.assertEqual([path.name for path in written], ["gateway.json"])
        self.assertFalse(self.paths.config.exists())
        init_home(self.paths, settings(allow_lan=True))
        self.assertTrue(load_settings(self.paths).allow_lan)
        self.assertTrue(self.paths.config.exists())
        init_home(self.paths)
        self.assertEqual(load_settings(self.paths).upstream, "https://llm.example.com/api")

    def test_handoff_holds_no_values(self) -> None:
        init_home(self.paths, settings(port=4100))
        config.write_handoff(self.paths, load_settings(self.paths), "1.0.22")
        handoff = json.loads(self.read(self.paths.handoff))
        self.assertEqual(handoff["baseUrl"], "http://127.0.0.1:4100")
        self.assertNotIn("keyFile", handoff)
        self.assertNotIn("keyName", handoff)
        config.write_handoff(self.paths, settings(allow_lan=True), "1.0.22")
        handoff = json.loads(self.read(self.paths.handoff))
        self.assertEqual(handoff["keyName"], "LITELLM_MASTER_KEY")
        self.assertEqual(handoff["defaultModel"], "model-a")
        self.assertTrue(handoff["keyFile"].endswith("gateway.env"))
        self.assertFalse(re.search(r"sk-|eyJ", json.dumps(handoff)))


if __name__ == "__main__":
    unittest.main()
