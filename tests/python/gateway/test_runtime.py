from __future__ import annotations

import asyncio
import os
import socket
import subprocess
import sys
import time
import types
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import patch as mock_patch

from gateway.support import HomeCase, fake_jwt, settings
from oep_gateway import cli, control, launcher, patch, secrets_file, state, token_refresh
from oep_gateway.config import MASTER_KEY_VARIABLE, TOKEN_VARIABLE, GatewaySettings, init_home, render_config, save_settings

SWITCHES = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass"]


def completed(code: int, stdout: str = "") -> subprocess.CompletedProcess[str]:
    return subprocess.CompletedProcess([], code, stdout, "")


class Status(HomeCase):
    def setUp(self) -> None:
        super().setUp()
        init_home(self.paths, settings())

    def test_status_mapping(self) -> None:
        cases = [
            # serving, pid recorded, pid alive -> state, ours
            (True, 42, True, "serving", True),
            (True, None, False, "serving", False),
            (True, 42, False, "serving", False),
            (False, 42, True, "starting", True),
            (False, 42, False, "stopped", False),
            (False, None, False, "stopped", False),
        ]
        for serving, pid, alive, expected, ours in cases:
            with self.subTest(serving=serving, pid=pid, alive=alive):
                state.update(self.paths.state, pid=pid)
                result = control.status(self.paths, {}, probe=lambda _port, s=serving: s,
                                        alive=lambda _pid, a=alive: a)
                self.assertEqual((result.state, result.ours), (expected, ours))

    def test_stop_refuses_a_gateway_it_did_not_start(self) -> None:
        state.update(self.paths.state, pid=None)
        with self.assertRaises(control.GatewayControlError) as raised:
            control.stop(self.paths, probe=lambda _p: True, alive=lambda _p: False)
        self.assertEqual(raised.exception.code, "not_ours")
        killed: list[int] = []
        state.update(self.paths.state, pid=7)
        control.stop(self.paths, probe=lambda _p: False, alive=lambda pid: pid == 7 and not killed,
                     killer=killed.append)
        self.assertEqual(killed, [7])

    def test_start_spawns_the_launcher_through_the_bootstrap(self) -> None:
        secrets_file.ensure_master_key(self.paths.secrets)
        python = self.home / "runtime" / "python.exe"
        save_settings(self.paths, settings(python=str(python)))
        spawned: list[list[str]] = []

        def spawner(command: object, log: Path, _env: object) -> int:
            spawned.append(list(command))  # type: ignore[call-overload]
            return 99

        result = control.start(self.paths, {}, probe=lambda _p: False, alive=lambda pid: pid == 99, spawner=spawner)
        self.assertEqual(result.state, "starting")
        interpreter = [str(python), "-I", "-X", "utf8", "-X", f"pycache_prefix={self.home / 'pycache'}", "-u",
                       str(python.parent / "oep_gateway_run.py")]
        self.assertEqual(spawned[0], [*interpreter, "--home", str(self.home), "launch"])
        # The command must parse with the real command line (the gateway exits at once otherwise).
        parsed = cli.parser().parse_args(spawned[0][len(interpreter):])
        self.assertEqual((parsed.action, parsed.home), ("launch", str(self.home)))
        task = control.launch_command(python, self.paths, refresh_if_due=True)
        parsed = cli.parser().parse_args(task[len(interpreter):])
        self.assertEqual((parsed.action, parsed.refresh_if_due), ("launch", True))

    def test_start_waits_for_an_existing_start_instead_of_spawning_twice(self) -> None:
        state.update(self.paths.state, pid=42)
        ready = False

        def sleep(_seconds: float) -> None:
            nonlocal ready
            ready = True

        def unexpected_spawn(*_args: object) -> int:
            self.fail("starting an existing gateway spawned a second copy")

        result = control.start(self.paths, {}, wait_seconds=2, probe=lambda _p: ready,
                               alive=lambda pid: pid == 42, occupied=lambda _p: False,
                               sleep=sleep, spawner=unexpected_spawn)
        self.assertEqual((result.state, result.pid), ("serving", 42))

    def test_detached_start_keeps_serving_with_redirected_utf8(self) -> None:
        with socket.socket() as candidate:
            candidate.bind(("127.0.0.1", 0))
            port = candidate.getsockname()[1]
        save_settings(self.paths, settings(python=sys.executable, port=port))
        secrets_file.set_value(self.paths.secrets, TOKEN_VARIABLE, fake_jwt(3600))
        bootstrap = self.home / "fixture.py"
        bootstrap.write_text(f"""import sys
from http.server import BaseHTTPRequestHandler, HTTPServer
assert sys.flags.utf8_mode == 1 and not sys.stdout.isatty()
print('Gateway starting \\u2588\\U0001f680', flush=True)
class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200 if self.path in ('/health/liveliness', '/v1/models') else 404)
        self.end_headers()
        if self.path == '/v1/models':
            self.wfile.write(b'{{"data": [{{"id": "model-a"}}, {{"id": "model-b"}}]}}')
HTTPServer(('127.0.0.1', {port}), Handler).serve_forever()
""", encoding="utf-8")
        children: list[subprocess.Popen] = []
        popen = subprocess.Popen

        def launch(*args, **kwargs):
            child = popen(*args, **kwargs)
            children.append(child)
            return child

        env = {**os.environ, "PYTHONUTF8": "0", "PYTHONIOENCODING": "cp1252"}
        try:
            # Standard urllib requests would go to this unavailable proxy even though the gateway is listening locally.
            proxy = {"http_proxy": "http://127.0.0.1:1", "no_proxy": "192.0.2.1"}
            with (mock_patch.object(control, "bootstrap_of", return_value=bootstrap),
                  mock_patch.object(subprocess, "Popen", side_effect=launch), mock_patch.dict(os.environ, proxy)):
                result = control.start(self.paths, env, wait_seconds=8)
                self.assertTrue(control.health(port))
                self.assertEqual(control.verify_models(self.paths), {"ok": True, "port": port, "count": 2})
            self.assertEqual((result.state, result.ours), ("serving", True))
            self.assertEqual(result.pid, children[0].pid)
            if sys.platform == "win32":
                self.assertFalse(control.process_alive(children[0].pid, self.home / "other.exe"))
            time.sleep(0.25)
            self.assertTrue(control.health(port))
            self.assertIn("Gateway starting \u2588\U0001f680", self.read(self.paths.log))
        finally:
            for child in children:
                if child.poll() is None:
                    control.kill_tree(child.pid)
                child.wait(timeout=5)

    def test_start_reports_a_classified_error_when_the_child_exits_early(self) -> None:
        with socket.socket() as candidate:
            candidate.bind(("127.0.0.1", 0))
            port = candidate.getsockname()[1]
        save_settings(self.paths, settings(python=sys.executable, port=port))
        token = fake_jwt(3600)
        secrets_file.set_value(self.paths.secrets, TOKEN_VARIABLE, token)
        bootstrap = self.home / "exit.py"
        bootstrap.write_text(f"raise ImportError({token!r})\n", encoding="utf-8")
        with mock_patch.object(control, "bootstrap_of", return_value=bootstrap), mock_patch.object(cli, "emit") as emit:
            self.assertEqual(cli.main(["--home", str(self.home), "start", "--wait", "8"]), 1)
        report = emit.call_args.args[0]
        self.assertEqual((report["state"], report["code"], report["log_file"]), ("stopped", "crashed", "logs/gateway.log"))
        self.assertEqual(report["issue"], {"code": "crashed", "summary": "runtime-import"})
        self.assertEqual(report["log_summary"], "The gateway could not import a required component.")
        self.assertNotIn(token, str(report))

    def test_start_refuses_unconfigured_or_unmanaged(self) -> None:
        save_settings(self.paths, GatewaySettings())
        with self.assertRaises(control.GatewayControlError):
            control.start(self.paths, {}, probe=lambda _p: False, alive=lambda _p: False, spawner=lambda *_: 1)
        save_settings(self.paths, settings(managed=False))
        with self.assertRaises(control.GatewayControlError) as raised:
            control.start(self.paths, {}, probe=lambda _p: False, alive=lambda _p: False, spawner=lambda *_: 1)
        self.assertEqual(raised.exception.code, "not_managed")

    def test_status_explains_stopped_gateway_and_summarizes_crashes_without_log_values(self) -> None:
        def issue(occupied: bool = False):
            return control.status(self.paths, {}, probe=lambda _p: False, alive=lambda _p: False,
                                  occupied=lambda _p: occupied).issue

        save_settings(self.paths, GatewaySettings())
        self.assertEqual(issue(), {"code": "upstream-missing"})
        save_settings(self.paths, settings())
        self.assertEqual(issue(), {"code": "token-missing"})
        secrets_file.set_value(self.paths.secrets, TOKEN_VARIABLE, fake_jwt(-60))
        self.assertEqual(issue(), {"code": "token-expired"})
        token = fake_jwt(3600)
        secrets_file.set_value(self.paths.secrets, TOKEN_VARIABLE, token)
        self.assertEqual(issue(), {"code": "not-running"})
        self.assertEqual(issue(occupied=True), {"code": "port-in-use"})
        state.update(self.paths.state, pid=123456)
        self.paths.log.write_text("=== gateway start synthetic ===\nModuleNotFoundError: " + token, encoding="utf-8")
        self.assertEqual(issue(), {"code": "crashed", "summary": "runtime-import"})

    def test_model_verification_requires_every_configured_alias(self) -> None:
        rows = [{"id": "model-a"}, {"id": "synthetic-extra"}]
        with mock_patch.object(control, "_request", return_value=(200, {"data": rows})) as request:
            self.assertEqual(control.verify_models(self.paths), {"ok": False, "code": "models_missing"})
            rows.append({"id": "model-b"})
            self.assertEqual(control.verify_models(self.paths), {"ok": True, "port": 4000, "count": 2})
        request.assert_called_with("http://127.0.0.1:4000/v1/models", "", None, 10.0)


class Launcher(HomeCase):
    def setUp(self) -> None:
        super().setUp()
        init_home(self.paths, settings())
        secrets_file.ensure_master_key(self.paths.secrets)
        self.messages: list[str] = []

    def test_offline_environment_and_loopback(self) -> None:
        self.paths.secrets.unlink()
        secrets_file.set_value(self.paths.secrets, TOKEN_VARIABLE, fake_jwt(86400))
        environ: dict[str, str] = {"NO_DOCS": "False", MASTER_KEY_VARIABLE: "other"}
        prepared = launcher.prepare(self.paths, None, environ, self.messages.append, in_use=lambda _p: False)
        assert not isinstance(prepared, int)
        port, arguments = prepared
        self.assertEqual(port, 4000)
        self.assertEqual(arguments[-2:], ["--host", "127.0.0.1"])
        self.assertEqual(environ["LITELLM_LOCAL_MODEL_COST_MAP"], "True")
        self.assertEqual(environ["NO_DOCS"], "False")
        self.assertNotIn(MASTER_KEY_VARIABLE, environ)
        self.assertTrue(all(name in environ for name in launcher.OFFLINE_ENVIRONMENT))

    def test_lan_binds_all_addresses(self) -> None:
        init_home(self.paths, settings(allow_lan=True))
        secrets_file.set_value(self.paths.secrets, TOKEN_VARIABLE, fake_jwt(86400))
        prepared = launcher.prepare(self.paths, None, {}, self.messages.append, in_use=lambda _p: False)
        assert not isinstance(prepared, int)
        self.assertEqual(prepared[1][-2:], ["--host", "0.0.0.0"])
        self.paths.secrets.unlink()
        secrets_file.set_value(self.paths.secrets, TOKEN_VARIABLE, fake_jwt(86400))
        self.assertEqual(launcher.prepare(self.paths, None, {}, self.messages.append, in_use=lambda _p: False),
                         launcher.EXIT_NOT_READY)

    def test_legacy_local_config_migrates_and_ignores_the_old_key(self) -> None:
        self.paths.config.write_text(render_config(settings(allow_lan=True)), encoding="utf-8")
        secrets_file.set_value(self.paths.secrets, TOKEN_VARIABLE, fake_jwt(86400))
        environ: dict[str, str] = {}
        prepared = launcher.prepare(self.paths, None, environ, self.messages.append, in_use=lambda _p: False)
        self.assertIsInstance(prepared, tuple)
        self.assertIn("master_key: null", self.read(self.paths.config))
        self.assertNotIn(MASTER_KEY_VARIABLE, environ)

    def test_lan_auth_only_supplies_the_key_for_the_direct_loopback_peer(self) -> None:
        key = secrets_file.master_key(self.paths.secrets)
        expected = f"Bearer {key}".encode()
        status = []

        async def require_key(scope, _receive, _send):
            supplied = dict(scope["headers"]).get(b"authorization")
            status.append(200 if supplied == expected else 401)

        async def send(message):
            if message["type"] == "http.response.start":
                status.append(message["status"])

        handle = launcher.lan_auth(require_key, key)
        for peer, headers in (
            ("127.0.0.1", []),
            ("192.0.2.2", []),
            ("192.0.2.2", [(b"x-forwarded-for", b"127.0.0.1")]),
            ("192.0.2.2", [(b"authorization", b"Bearer invalid")]),
            ("192.0.2.2", [(b"authorization", expected)]),
            ("192.0.2.2", [(b"x-api-key", key.encode())]),
        ):
            scope = {"type": "http", "path": "/v1/models", "client": (peer, 49152), "headers": headers}
            asyncio.run(handle(scope, None, send))
        self.assertEqual(status, [200, 401, 401, 401, 200, 200])

    def test_refuses_missing_or_expired_token_and_served_port(self) -> None:
        self.assertEqual(launcher.prepare(self.paths, None, {}, self.messages.append), launcher.EXIT_NOT_READY)
        secrets_file.set_value(self.paths.secrets, TOKEN_VARIABLE, fake_jwt(-60))
        self.assertEqual(launcher.prepare(self.paths, None, {}, self.messages.append), launcher.EXIT_NOT_READY)
        secrets_file.set_value(self.paths.secrets, TOKEN_VARIABLE, fake_jwt(86400))
        self.assertEqual(launcher.prepare(self.paths, None, {}, self.messages.append, in_use=lambda _p: True),
                         launcher.EXIT_ALREADY_SERVED)
        key = secrets_file.master_key(self.paths.secrets)
        self.assertFalse(any(key in message for message in self.messages))

    def test_unconfigured_upstream_does_not_start(self) -> None:
        save_settings(self.paths, GatewaySettings())
        self.assertEqual(launcher.prepare(self.paths, None, {}, self.messages.append), launcher.EXIT_NOT_READY)


class TokenRefresh(HomeCase):
    def setUp(self) -> None:
        super().setUp()
        init_home(self.paths, settings())
        self.calls: list[list[str]] = []

    def runner(self, code: int, stdout: str = ""):  # type: ignore[no-untyped-def]
        def run(arguments: object, _timeout: float) -> subprocess.CompletedProcess[str]:
            self.calls.append(list(arguments))  # type: ignore[call-overload]
            return completed(code, stdout)

        return run

    def test_renews_through_powershell_with_required_switches(self) -> None:
        token = fake_jwt(20 * 86400)
        result = token_refresh.refresh(self.paths, settings(), runner=self.runner(0, "noise\nOEP-TOKEN:" + token),
                                       platform="win32")
        self.assertEqual(result.code, "renewed")
        self.assertEqual(secrets_file.read(self.paths.secrets)[TOKEN_VARIABLE], token)
        self.assertEqual(self.calls[0][1:5], SWITCHES)
        self.assertEqual(self.calls[0][5], "-EncodedCommand")
        self.assertNotIn(token, str(result.to_json()))
        self.assertEqual(token_refresh.service_of(settings()), "https://llm.example.com")

    def test_failures_are_named(self) -> None:
        for code, name in ((10, "no_kerberos_ticket"), (11, "kerberos_rejected"), (12, "no_token_issued"),
                           (9, "script_failed")):
            with self.subTest(code=code):
                result = token_refresh.refresh(self.paths, settings(), runner=self.runner(code), platform="win32")
                self.assertEqual((result.ok, result.code), (False, name))
                self.assertEqual(state.read(self.paths.state)["last_refresh_error"], name)
        expired = token_refresh.refresh(self.paths, settings(), runner=self.runner(0, "OEP-TOKEN:" + fake_jwt(-10)),
                                        platform="win32")
        self.assertEqual(expired.code, "expired_token")

    def test_not_due_and_no_upstream(self) -> None:
        secrets_file.set_value(self.paths.secrets, TOKEN_VARIABLE, fake_jwt(20 * 86400))
        self.assertEqual(token_refresh.refresh(self.paths, settings(), runner=self.runner(0), platform="win32").code,
                         "not_due")
        self.assertEqual(token_refresh.refresh(self.paths, GatewaySettings(), runner=self.runner(0)).code,
                         "no_upstream")
        self.assertEqual(self.calls, [])

    def test_script_follows_redirects_one_hop_at_a_time(self) -> None:
        script = token_refresh.REFRESH_SCRIPT
        self.assertIn("UseDefaultCredentials = $upstream.Scheme -eq 'https'", script)
        self.assertIn("AllowAutoRedirect = $false", script)
        self.assertIn("for ($hop = 1; $hop -le 10; $hop++)", script)

    def test_script_uses_only_windows_klist(self) -> None:
        script = token_refresh.REFRESH_SCRIPT
        self.assertIn('$systemDirectory = [Environment]::SystemDirectory', script)
        self.assertIn("$klist = Join-Path $systemDirectory 'klist.exe'", script)
        self.assertIn(r"'Sysnative\klist.exe'", script)
        self.assertIn('[Environment]::Is64BitOperatingSystem -and -not [Environment]::Is64BitProcess', script)
        self.assertIn('if (Test-Path -LiteralPath $klist -PathType Leaf)', script)
        self.assertIn('$tickets = (& $klist 2>&1 | Out-String)', script)

    @unittest.skipUnless(sys.platform == 'win32', 'requires Windows PowerShell')
    def test_missing_windows_klist_reaches_handshake_without_running_path_klist(self) -> None:
        shadow = self.home / 'klist.cmd'
        shadow.write_text('@echo PATH klist ran\n', encoding='ascii')
        script = token_refresh.REFRESH_SCRIPT.replace(
            'Add-Type -AssemblyName System.Net.Http', "[Console]::WriteLine('handshake'); exit 0", 1)
        script = script.replace("[Environment]::SystemDirectory", token_refresh.quoted(str(self.home)), 1)
        command = f"& {{ {script} }} -Base 'https://fixture.example.invalid' -SignIn '/login'"
        result = subprocess.run([token_refresh.powershell_executable(), *SWITCHES, '-Command', command],
                                capture_output=True, text=True, timeout=15,
                                env={**os.environ, 'PATH': str(self.home) + os.pathsep + os.environ.get('PATH', '')})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), 'handshake')

    @unittest.skipUnless(sys.platform == 'win32', 'requires Windows PowerShell')
    def test_redirect_validates_the_resolved_target_before_sending_windows_credentials(self) -> None:
        function = token_refresh.REFRESH_SCRIPT.split('function Get-SignInRedirect', 1)[1].split('Add-Type', 1)[0]
        command = 'function Get-SignInRedirect' + function + r"""
        $base = [Uri]'https://fixture.example.invalid'
        $current = [Uri]'https://fixture.example.invalid/auth/start'
        foreach ($location in @('../login', 'https://fixture.example.invalid/next',
            'http://fixture.example.invalid/login', '//unrelated.invalid/login',
            'https://fixture.example.invalid.unrelated.invalid/login', 'https://user@fixture.example.invalid/login')) {
            $result = Get-SignInRedirect $base $current $location
            if ($result) { $result.AbsoluteUri } else { 'blocked' }
        }
        """
        result = token_refresh.run_powershell([token_refresh.powershell_executable(), *SWITCHES, '-Command', command], 15)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.splitlines(), ['https://fixture.example.invalid/login',
                         'https://fixture.example.invalid/next', 'blocked', 'blocked', 'blocked', 'blocked'])


class Autostart(HomeCase):
    def test_task_registration_is_per_user_without_elevation(self) -> None:
        init_home(self.paths, settings(python=str(self.home / "runtime" / "python.exe")))
        calls: list[list[str]] = []

        class Keys(control.RunKey):
            def __init__(self) -> None:
                self.value: str | None = None

            def get(self) -> str | None:
                return self.value

            def set(self, command: str) -> None:
                self.value = command

            def delete(self) -> None:
                self.value = None

        keys = Keys()
        result = control.set_autostart(self.paths, True, {}, runner=lambda a: calls.append(list(a)) or completed(0),
                                       run_key=keys)
        self.assertEqual(result["task"], True)
        self.assertEqual(calls[0][1:5], SWITCHES)
        script = calls[0][-1]
        self.assertIn("-RunLevel Limited", script)
        self.assertIn("-AtLogOn", script)
        self.assertIn("'OEP LLM Gateway'", script)
        self.assertIn("--refresh-if-due", script)
        refused = control.set_autostart(self.paths, True, {}, runner=lambda _a: completed(1), run_key=keys)
        self.assertTrue(refused["run_key"])
        self.assertIn("start --refresh-if-due", keys.value or "")
        control.set_autostart(self.paths, False, {}, runner=lambda _a: completed(1), run_key=keys)
        self.assertIsNone(keys.value)

    def test_existing_windowless_logon_registration_routes_through_start(self) -> None:
        result = control.status(self.paths, {}, probe=lambda _p: False, occupied=lambda _p: False)
        arguments = ["--home", str(self.home), "launch", "--refresh-if-due"]
        with mock_patch.object(sys, "executable", str(self.home / "pythonw.exe")), \
             mock_patch.object(control, "start", return_value=result) as start, mock_patch.object(cli, "emit"):
            cli.main(arguments)
        start.assert_called_once_with(self.paths, refresh_if_due=True)


class Patch(unittest.TestCase):
    def test_drops_chunks_without_choices_and_is_idempotent(self) -> None:
        class Splitter:
            def __init__(self, chunks: list[object]) -> None:
                self.chunks = iter(chunks)

            def __next__(self) -> object:
                return next(self.chunks)

            async def __anext__(self) -> object:
                return next(self.chunks)

        module = types.ModuleType("fake")
        module._CombinedChunkSplitter = Splitter  # type: ignore[attr-defined]
        patch.apply(module)
        patch.apply(module)
        good = types.SimpleNamespace(choices=[1])
        splitter = Splitter([types.SimpleNamespace(choices=[]), good])
        self.assertIs(next(splitter), good)
        with self.assertRaises(patch.GatewayPatchError):
            patch.apply(types.ModuleType("empty"))


class Expiry(unittest.TestCase):
    def test_days_left_uses_given_time(self) -> None:
        info = secrets_file.TokenInfo(True, True, datetime(2026, 12, 10, tzinfo=UTC))
        self.assertAlmostEqual(info.days_left(datetime(2026, 11, 30, tzinfo=UTC)) or 0, 10)
        self.assertTrue(info.expired(datetime(2026, 12, 10, tzinfo=UTC) + timedelta(seconds=1)))


if __name__ == "__main__":
    unittest.main()
