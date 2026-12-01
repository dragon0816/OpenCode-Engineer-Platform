from __future__ import annotations

import contextlib
import io
import json
import unittest

from gateway.support import HomeCase, fake_jwt, settings
from oep_gateway import cli, secrets_file
from oep_gateway.config import MASTER_KEY_VARIABLE, TOKEN_VARIABLE, load_settings


def run_cli(*arguments: str) -> tuple[int, dict[str, object], str]:
    output = io.StringIO()
    errors = io.StringIO()
    with contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
        code = cli.main(list(arguments))
    text = output.getvalue()
    return code, json.loads(text.strip().splitlines()[-1]), text + errors.getvalue()


class TokenFile(HomeCase):
    def test_key_generated_once_and_kept(self) -> None:
        self.assertTrue(secrets_file.ensure_master_key(self.paths.secrets))
        first = secrets_file.master_key(self.paths.secrets)
        self.assertTrue(first.startswith("sk-oep-"))
        self.assertEqual(len(first), len("sk-oep-") + 32)
        self.assertFalse(secrets_file.ensure_master_key(self.paths.secrets))
        self.assertEqual(secrets_file.master_key(self.paths.secrets), first)

    def test_environment_key_never_replaces_the_file(self) -> None:
        secrets_file.ensure_master_key(self.paths.secrets)
        key = secrets_file.master_key(self.paths.secrets)
        environ = {MASTER_KEY_VARIABLE: "other", TOKEN_VARIABLE: "stale"}
        missing = secrets_file.load_into(environ, self.paths.secrets, allow_lan=True)
        self.assertEqual(environ[MASTER_KEY_VARIABLE], key)
        self.assertNotIn(TOKEN_VARIABLE, environ)
        self.assertEqual(missing, [TOKEN_VARIABLE])

    def test_set_value_keeps_other_lines_and_backup(self) -> None:
        self.paths.secrets.write_text("# note\nOTHER=1\n", encoding="utf-8")
        secrets_file.set_value(self.paths.secrets, TOKEN_VARIABLE, "abc")
        self.assertEqual(secrets_file.read(self.paths.secrets), {"OTHER": "1", TOKEN_VARIABLE: "abc"})
        self.assertTrue(self.paths.secrets.with_name("gateway.env.bak").exists())
        with self.assertRaises(ValueError):
            secrets_file.set_value(self.paths.secrets, TOKEN_VARIABLE, "a\nb")

    def test_token_info_reports_expiry_only(self) -> None:
        info = secrets_file.token_info(fake_jwt(3 * 86400))
        self.assertTrue(info.readable)
        shown = info.to_json()
        self.assertAlmostEqual(float(shown["days_left"]), 3.0, delta=0.1)
        self.assertNotIn("eyJ", json.dumps(shown))
        self.assertTrue(secrets_file.token_info(fake_jwt(-5)).expired())
        self.assertFalse(secrets_file.token_info("not-a-jwt").readable)


class CommandLine(HomeCase):
    def settings_file(self, **changes: object) -> str:
        path = self.home / "in.json"
        data = settings(**changes).to_json()
        path.write_text(json.dumps(data), encoding="utf-8")
        return str(path)

    def test_init_reinstall_preserves_key_and_prints_no_values(self) -> None:
        code, first, text = run_cli("--home", str(self.home), "init", "--settings-json", self.settings_file(allow_lan=True),
                                    "--version", "1.0.22")
        self.assertEqual(code, 0)
        self.assertTrue(first["key_generated"])
        key = secrets_file.master_key(self.paths.secrets)
        self.assertNotIn(key, text)
        code, second, text = run_cli("--home", str(self.home), "init", "--settings-json",
                                     self.settings_file(allow_lan=True))
        self.assertEqual(code, 0)
        self.assertFalse(second["key_generated"])
        self.assertEqual(secrets_file.master_key(self.paths.secrets), key)
        self.assertNotIn(key, text)
        self.assertNotIn(key, self.everything())
        self.assertTrue(load_settings(self.paths).allow_lan)

    def test_local_to_lan_and_back_keeps_the_upstream_token(self) -> None:
        args = ("--home", str(self.home))
        code, result, _ = run_cli(*args, "init", "--settings-json", self.settings_file())
        self.assertEqual(code, 0)
        self.assertFalse(result["key_generated"])
        self.assertFalse(self.paths.secrets.exists())
        token = fake_jwt(86400)
        secrets_file.set_value(self.paths.secrets, TOKEN_VARIABLE, token)
        self.assertEqual(run_cli(*args, "set", "--allow-lan", "on")[0], 0)
        first_key = secrets_file.master_key(self.paths.secrets)
        self.assertTrue(bool(first_key))
        self.assertEqual(run_cli(*args, "set", "--allow-lan", "off")[0], 0)
        self.assertIn("master_key: null", self.read(self.paths.config))
        self.assertEqual(run_cli(*args, "set", "--allow-lan", "on")[0], 0)
        self.assertTrue(first_key != secrets_file.master_key(self.paths.secrets))
        self.assertTrue(secrets_file.read(self.paths.secrets).get(TOKEN_VARIABLE) == token)

    def test_set_updates_upstream_models_and_lan(self) -> None:
        run_cli("--home", str(self.home), "init")
        code, result, _ = run_cli("--home", str(self.home), "set", "--upstream", "https://llm.example.com/v1",
                                  "--models", "m1, m2", "--allow-lan", "on")
        self.assertEqual(code, 0)
        self.assertTrue(result["configured"])
        current = load_settings(self.paths)
        self.assertEqual([m.name for m in current.models], ["m1", "m2"])
        self.assertEqual(current.default_model, "m1")
        self.assertTrue(current.allow_lan)
        self.assertIn("hosted_vllm/m2", self.read(self.paths.config))
        code, result, _ = run_cli("--home", str(self.home), "set", "--upstream", "http://llm.example.com")
        self.assertEqual((code, result["code"]), (1, "config"))

    def test_status_of_empty_home(self) -> None:
        code, result, _ = run_cli("--home", str(self.home), "status")
        self.assertEqual(code, 0)
        self.assertIn(result["state"], ("stopped", "serving"))
        self.assertFalse(result["configured"])
        self.assertIn("no_upstream", result["config_problems"])


if __name__ == "__main__":
    unittest.main()
