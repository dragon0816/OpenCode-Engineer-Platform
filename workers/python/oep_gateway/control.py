"""Start, stop, inspect and test the gateway; switch its autostart.

Ported from AEP src/llm_gateway/control.py at 861d0c0. Used by OEP's Settings
card and setup through `oep_gateway_run.py`. Standard library only: this runs
in OEP's bundled Python, the gateway in its own runtime folder.

Status `state`:
    serving   /health/liveliness answers on 127.0.0.1:<port>
    starting  the gateway process OEP started is alive, the port not yet
    stopped   neither
and `ours` says whether the serving process is the one in state.json (a
gateway someone else runs on the same port is reported, never stopped).
"""

from __future__ import annotations

import json
import os
import re
import shutil
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

from oep_gateway import LOOPBACK, PINNED_LITELLM_VERSION, secrets_file, state
from oep_gateway.config import (
    MASTER_KEY_VARIABLE,
    TOKEN_VARIABLE,
    GatewayConfigError,
    GatewayPaths,
    GatewaySettings,
    derived_config_stale,
    load_settings,
    read_launch_config,
    repairable_settings,
    validate_config_text,
)
from oep_gateway.token_refresh import POWERSHELL_SWITCHES, powershell_executable, quoted

PYTHON_VARIABLE = "OEP_GATEWAY_PYTHON"
TASK_NAME = "OEP LLM Gateway"
RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"
RUN_VALUE = "OEP LLM Gateway"
LOG_LIMIT_BYTES = 10 * 1024 * 1024
TEST_PROMPT = "Reply with exactly: OK"
#: The bootstrap beside the package that puts the runtime's site-packages on
#: the path (the embeddable Python ignores PYTHONPATH).
BOOTSTRAP = "oep_gateway_run.py"
# These requests target the local listener, even when Windows or the environment supplies a proxy.
_loopback_http = urllib.request.build_opener(urllib.request.ProxyHandler({}))


class GatewayControlError(Exception):
    def __init__(self, code: str, message: str) -> None:
        self.code = code
        super().__init__(message)


# --- probing -------------------------------------------------------------------


def health(port: int, timeout: float = 2.0) -> bool:
    """Whether LiteLLM's liveness probe answers (no key needed)."""
    url = f"http://{LOOPBACK}:{port}/health/liveliness"
    try:
        with _loopback_http.open(url, timeout=timeout) as response:  # noqa: S310 - loopback
            return bool(response.status == 200)
    except (urllib.error.URLError, OSError, ValueError):
        return False


def port_in_use(port: int) -> bool:
    try:
        with socket.create_connection((LOOPBACK, port), timeout=0.5):
            return True
    except OSError:
        return False


def process_alive(pid: int, python: Path | None = None) -> bool:
    if pid <= 0:
        return False
    if sys.platform == "win32":
        import ctypes
        from ctypes import wintypes

        kernel32 = ctypes.windll.kernel32
        handle = kernel32.OpenProcess(0x1000, False, pid)  # QUERY_LIMITED_INFORMATION
        if not handle:
            return False
        try:
            code = ctypes.c_ulong()
            if not kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
                return False
            if code.value != 259:  # STILL_ACTIVE
                return False
            if python is None:
                return True
            # A recycled PID can belong to a different application. Never stop it to recover the gateway.
            image = ctypes.create_unicode_buffer(32_768)
            length = wintypes.DWORD(len(image))
            if not kernel32.QueryFullProcessImageNameW(handle, 0, image, ctypes.byref(length)):
                return False
            if not python.is_absolute():
                python = Path(shutil.which(str(python)) or python)
            actual = os.path.normcase(os.path.realpath(image.value))
            expected = os.path.normcase(os.path.realpath(python))
            console = os.path.normcase(os.path.realpath(python.with_name("python.exe"))) if python.name.lower() == "pythonw.exe" else expected
            return actual in (expected, console)
        finally:
            kernel32.CloseHandle(handle)
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    return True


def gateway_python(paths: GatewayPaths, settings: GatewaySettings, environ: Mapping[str, str]) -> Path:
    chosen = settings.python or environ.get(PYTHON_VARIABLE)
    if chosen:
        return Path(chosen)
    bundled = paths.runtime / "python.exe"
    return bundled if settings.managed and bundled.is_file() else Path(sys.executable)


def windowless(python: Path) -> Path:
    """Keep the autostart trampoline quiet until it spawns the gateway with a log."""
    candidate = python.with_name("pythonw.exe")
    if python.name.lower() == "python.exe" and candidate.is_file():
        return candidate
    return python


def installed_litellm(python: Path) -> str | None:
    """LiteLLM's version in the gateway's environment, read from its files
    (LiteLLM is never imported into OEP's process)."""
    roots = [
        python.parent / "Lib" / "site-packages",
        python.parent.parent / "Lib" / "site-packages",
    ]
    roots += sorted((python.parent.parent / "lib").glob("python3*/site-packages"))
    for root in roots:
        for info in sorted(root.glob("litellm-*.dist-info")):
            return info.name[len("litellm-") : -len(".dist-info")]
    return None


# --- status --------------------------------------------------------------------


@dataclass
class GatewayStatus:
    state: str
    port: int
    ours: bool
    pid: int | None
    config_problems: list[str]
    token: dict[str, object]
    key_present: bool
    last_refresh_at: str | None
    last_refresh_error: str | None
    last_test: object
    litellm_version: str | None
    managed: bool = True
    configured: bool = False
    upstream_configured: bool = False
    allow_lan: bool = False
    auth_current: bool = False
    started_at: str | None = None
    autostart: dict[str, object] = field(default_factory=dict)
    issue: dict[str, object] | None = None
    config_stale: bool = False
    port_changed: bool = False

    def to_json(self) -> dict[str, object]:
        return {
            "state": self.state,
            "port": self.port,
            "ours": self.ours,
            "pid": self.pid,
            "config_ok": not self.config_problems,
            "config_problems": self.config_problems,
            "configured": self.configured,
            "upstream_configured": self.upstream_configured,
            "token": self.token,
            "key_present": self.key_present,
            "last_refresh_at": self.last_refresh_at,
            "last_refresh_error": self.last_refresh_error,
            "last_test": self.last_test,
            "litellm_version": self.litellm_version,
            "litellm_pinned": PINNED_LITELLM_VERSION,
            "managed": self.managed,
            "allow_lan": self.allow_lan,
            "auth_current": self.auth_current,
            "started_at": self.started_at,
            "autostart": self.autostart,
            "issue": self.issue,
            "config_stale": self.config_stale,
            "port_changed": self.port_changed,
        }


def crash_summary(log: Path) -> str:
    """Classify the tail of the last start. Log text can echo upstream credentials."""
    try:
        with log.open("rb") as source:
            source.seek(max(0, source.seek(0, os.SEEK_END) - 16384))
            tail = source.read(16384).decode("utf-8", "replace").rsplit("=== gateway start ", 1)[-1]
    except OSError:
        return "unexpected-exit"
    startup_error = False
    for line in reversed(tail.splitlines()[-40:]):
        if re.search(r"address already in use|winerror 10048|errno 98", line, re.I):
            return "address-in-use"
        if "the streaming patch" in line or line.startswith("gateway: cannot patch"):
            return "runtime-patch"
        if "LiteLLM is not installed" in line or "ModuleNotFoundError:" in line or "ImportError:" in line:
            return "runtime-import"
        if "UnicodeEncodeError:" in line:
            return "output-encoding"
        if "yaml." in line:
            return "invalid-yaml"
        if "Application startup failed" in line or "Traceback (most recent call last)" in line:
            startup_error = True
    return "startup-error" if startup_error else "unexpected-exit"


def status(
    paths: GatewayPaths,
    environ: Mapping[str, str] | None = None,
    *,
    probe: Callable[[int], bool] = health,
    alive: Callable[[int], bool] | None = None,
    occupied: Callable[[int], bool] = port_in_use,
    autostart_query: Callable[[], dict[str, object]] | None = None,
) -> GatewayStatus:
    env = os.environ if environ is None else environ
    problems: list[str] = []
    issue: dict[str, object] | None = None
    try:
        settings = load_settings(paths)
    except GatewayConfigError as error:
        settings, _ = repairable_settings(paths)
        problems.append(str(error))
        issue = {"code": "models-invalid" if error.field == "models" else "config-invalid"}
        if error.line is not None:
            issue.update(line=error.line, column=error.column)
    valid_settings = issue is None
    problems += settings.problems()
    if settings.configured:
        try:
            problems += validate_config_text(paths.config.read_text(encoding="utf-8"), settings.allow_lan)
        except (OSError, UnicodeError):
            problems.append("no_configuration")
    try:
        values = secrets_file.read(settings.secrets_path(paths))
    except (OSError, UnicodeError):
        values = {}
    token = secrets_file.token_info(values.get(TOKEN_VARIABLE))
    facts = state.read(paths.state)
    raw_pid = facts.get("pid")
    pid = raw_pid if isinstance(raw_pid, int) and not isinstance(raw_pid, bool) else None
    python = gateway_python(paths, settings, env)
    running = pid is not None and (alive(pid) if alive else process_alive(pid, python))
    same_port = facts.get("port", settings.port) == settings.port
    serving = (issue is None or running) and probe(settings.port)
    current = "serving" if serving else "starting" if running else "stopped"
    refreshed = facts.get("last_refresh_at")
    refresh_error = facts.get("last_refresh_error")
    started_at = facts.get("started_at")
    if issue is None and (not serving or not (running and same_port)):
        if serving or (not running or not same_port) and occupied(settings.port):
            issue = {"code": "port-in-use"}
        elif not settings.configured:
            issue = {"code": "upstream-missing"}
        elif not token.present:
            issue = {"code": "token-missing"}
        elif token.expired():
            issue = {"code": "token-expired"}
        elif not running:
            summary = ("runtime-launch" if facts.get("start_failed") is True
                       else crash_summary(paths.log) if pid is not None else None)
            issue = {"code": "crashed", "summary": summary} if summary else {"code": "not-running"}
    return GatewayStatus(
        state=current,
        port=settings.port,
        ours=running,
        pid=pid if running else None,
        config_problems=problems,
        token=token.to_json(),
        key_present=settings.allow_lan and bool(values.get(MASTER_KEY_VARIABLE)),
        last_refresh_at=refreshed if isinstance(refreshed, str) else None,
        last_refresh_error=refresh_error if isinstance(refresh_error, str) else None,
        last_test=facts.get("last_test"),
        litellm_version=installed_litellm(python),
        managed=settings.managed,
        configured=settings.configured,
        upstream_configured=bool(settings.upstream),
        allow_lan=settings.allow_lan,
        auth_current=running and same_port and facts.get("auth_mode") == settings.auth_mode,
        started_at=started_at if running and isinstance(started_at, str) else None,
        autostart=autostart_query() if autostart_query else {},
        issue=issue,
        config_stale=valid_settings and derived_config_stale(paths, settings),
        port_changed=running and not same_port,
    )


# --- start / stop --------------------------------------------------------------


def refuse_unmanaged(settings: GatewaySettings, action: str) -> None:
    if not settings.managed:
        raise GatewayControlError(
            "not_managed",
            f"This gateway is run outside OEP (gateway.json managed=false); OEP does not "
            f"{action} it. Use the tools it was set up with.",
        )


def bootstrap_of(python: Path) -> Path:
    """The bootstrap script in the gateway runtime beside its Python."""
    return python.parent / BOOTSTRAP


def bootstrap_command(python: Path, paths: GatewayPaths, action: str) -> list[str]:
    # Keep the LiteLLM cache in the gateway data folder, independent of where Python loads its source.
    # -I ignores PYTHONIOENCODING and PYTHONUTF8. The console executable writes UTF-8 to the redirected log.
    return [str(python), "-I", "-X", "utf8", "-X", f"pycache_prefix={paths.home / 'pycache'}", "-u",
            str(bootstrap_of(python)), "--home", str(paths.home), action]


def launch_command(python: Path, paths: GatewayPaths, *, refresh_if_due: bool = False) -> list[str]:
    console = python.with_name("python.exe") if python.name.lower() == "pythonw.exe" else python
    command = bootstrap_command(console, paths, "launch")
    if refresh_if_due:
        command.append("--refresh-if-due")
    return command


def rotate_log(log: Path, limit: int = LOG_LIMIT_BYTES) -> None:
    try:
        if log.stat().st_size > limit:
            os.replace(log, log.with_name(log.name + ".1"))
    except FileNotFoundError:
        return


Spawner = Callable[[Sequence[str], Path, Mapping[str, str]], int]


def spawn_detached(command: Sequence[str], log: Path, environ: Mapping[str, str]) -> int:
    log.parent.mkdir(parents=True, exist_ok=True)
    rotate_log(log)
    flags = 0
    if sys.platform == "win32":
        flags = subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW
    with log.open("ab") as output:
        output.write(f"=== gateway start {datetime.now(UTC).isoformat()} ===\n".encode())
        output.flush()
        process = subprocess.Popen(
            list(command),
            stdout=output,
            stderr=subprocess.STDOUT,
            stdin=subprocess.DEVNULL,
            env=dict(environ),
            creationflags=flags,
            close_fds=True,
        )
    return process.pid


def start(
    paths: GatewayPaths,
    environ: Mapping[str, str] | None = None,
    *,
    wait_seconds: float = 0.0,
    refresh_if_due: bool = False,
    probe: Callable[[int], bool] = health,
    alive: Callable[[int], bool] | None = None,
    occupied: Callable[[int], bool] = port_in_use,
    spawner: Spawner = spawn_detached,
    sleep: Callable[[float], None] = time.sleep,
) -> GatewayStatus:
    env = dict(os.environ if environ is None else environ)
    current = status(paths, env, probe=probe, alive=alive, occupied=occupied)
    settings = load_settings(paths)
    if current.issue and current.issue["code"] == "port-in-use":
        return current
    if current.state == "serving":
        return current
    pid = current.pid
    if pid is None:
        refuse_unmanaged(settings, "start")
        problems = settings.problems()
        if not problems:
            problems = validate_config_text(read_launch_config(paths, settings), settings.allow_lan)
        if problems:
            raise GatewayControlError("config", "; ".join(problems))
        python = gateway_python(paths, settings, env)
        try:
            pid = spawner(launch_command(python, paths, refresh_if_due=refresh_if_due), paths.log, env)
        except OSError:
            state.update(paths.state, pid=None, start_failed=True)
            return status(paths, env, probe=probe, alive=alive, occupied=occupied)
        state.update(paths.state, pid=pid, started_at=state.now_text(), port=settings.port, start_failed=None)
    deadline = time.monotonic() + wait_seconds
    while wait_seconds > 0 and time.monotonic() < deadline:
        current = status(paths, env, probe=probe, alive=alive, occupied=occupied)
        if current.state != "starting" or (current.issue and current.issue["code"] == "port-in-use"):
            return current
        sleep(max(0.0, min(0.5, deadline - time.monotonic())))
    return status(paths, env, probe=probe, alive=alive, occupied=occupied)


def stop(
    paths: GatewayPaths,
    *,
    probe: Callable[[int], bool] = health,
    alive: Callable[[int], bool] | None = None,
    killer: Callable[[int], None] | None = None,
) -> GatewayStatus:
    """Stop the gateway OEP started. One it did not start is left alone."""
    current = status(paths, probe=probe, alive=alive)
    if not current.managed:
        refuse_unmanaged(load_settings(paths), "stop")
    if current.pid is None:
        if current.state == "serving":
            raise GatewayControlError(
                "not_ours",
                f"Port {current.port} is served by a gateway OEP did not start; "
                "stop it where it was started.",
            )
        return current
    (killer or kill_tree)(current.pid)
    state.update(paths.state, pid=None)
    return status(paths, probe=probe, alive=alive)


def kill_tree(pid: int) -> None:
    if sys.platform == "win32":
        subprocess.run(
            ["taskkill", "/PID", str(pid), "/T", "/F"],
            capture_output=True,
            check=False,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    else:
        os.kill(pid, 15)


# --- test ----------------------------------------------------------------------


@dataclass(frozen=True)
class ModelCheck:
    model: str
    ok: bool
    code: str
    detail: str = ""
    seconds: float = 0.0

    def to_json(self) -> dict[str, object]:
        return {
            "model": self.model,
            "ok": self.ok,
            "code": self.code,
            "detail": self.detail,
            "seconds": round(self.seconds, 1),
        }


#: What an HTTP status from the gateway most likely means.
HINTS = {
    401: ("unauthorized", "the upstream sign-in may have expired: refresh the token, then restart"),
    404: ("unknown_model", "the model name is not in the gateway's list"),
    405: ("responses_api", "a model uses openai/ instead of hosted_vllm/ (Responses API)"),
    429: ("rate_limited", "the service is rate limiting; try again later"),
}


def _request(
    url: str, key: str, body: Mapping[str, object] | None, timeout: float
) -> tuple[int, object]:
    data = None if body is None else json.dumps(body).encode("utf-8")
    request = urllib.request.Request(  # noqa: S310 - loopback
        url,
        data=data,
        headers={"Content-Type": "application/json", **({"Authorization": f"Bearer {key}"} if key else {})},
        method="GET" if body is None else "POST",
    )
    try:
        with _loopback_http.open(request, timeout=timeout) as response:  # noqa: S310 - loopback
            return int(response.status), json.loads(response.read().decode("utf-8") or "null")
    except urllib.error.HTTPError as error:
        text = error.read().decode("utf-8", "replace")[:2000]
        try:
            return int(error.code), json.loads(text)
        except ValueError:
            return int(error.code), text


def verify_models(paths: GatewayPaths) -> dict[str, object]:
    settings = load_settings(paths)
    expected = {model.name for model in settings.models}
    try:
        code, listing = _request(f"http://{LOOPBACK}:{settings.port}/v1/models", "", None, 10.0)
    except (OSError, ValueError):
        return {"ok": False, "code": "not_running"}
    rows = listing.get("data") if isinstance(listing, dict) else None
    names = {row["id"] for row in rows if isinstance(row, dict) and isinstance(row.get("id"), str)} if isinstance(rows, list) else set()
    if code != 200 or not expected or not expected.issubset(names):
        return {"ok": False, "code": "models_missing"}
    return {"ok": True, "port": settings.port, "count": len(expected)}


def test(
    paths: GatewayPaths,
    *,
    models: Sequence[str] | None = None,
    timeout: float = 120.0,
    clock: Callable[[], float] = time.monotonic,
) -> list[ModelCheck]:
    """List the gateway's models, then ask each requested one for `OK`. Only
    result codes are kept: upstream error bodies may echo request data."""
    settings = load_settings(paths)
    key = "" if settings.managed else secrets_file.master_key(settings.secrets_path(paths))
    base = f"http://{LOOPBACK}:{settings.port}/v1"
    results: list[ModelCheck] = []
    try:
        code, listing = _request(f"{base}/models", key, None, 20.0)
    except (urllib.error.URLError, OSError):
        results.append(ModelCheck("(models)", False, "not_running"))
        _record(paths, results)
        return results
    if code != 200:
        name, hint = HINTS.get(code, ("http_error", f"HTTP {code}"))
        results.append(ModelCheck("(models)", False, name, hint))
        _record(paths, results)
        return results
    available = []
    if isinstance(listing, dict) and isinstance(listing.get("data"), list):
        available = [
            item["id"]
            for item in listing["data"]
            if isinstance(item, dict) and isinstance(item.get("id"), str)
        ]
    results.append(ModelCheck("(models)", True, "ok", ", ".join(available)[:500]))
    chosen = models or ([settings.default_model] if settings.default_model else available[:1])
    for model in chosen:
        started = clock()
        try:
            code, _answer = _request(
                f"{base}/chat/completions",
                key,
                {"model": model, "messages": [{"role": "user", "content": TEST_PROMPT}]},
                timeout,
            )
        except (urllib.error.URLError, OSError):
            results.append(ModelCheck(model, False, "no_answer", "", clock() - started))
            continue
        elapsed = clock() - started
        if code == 200:
            results.append(ModelCheck(model, True, "ok", "", elapsed))
        else:
            name, hint = HINTS.get(code, ("http_error", f"HTTP {code}"))
            results.append(ModelCheck(model, False, name, hint, elapsed))
    _record(paths, results)
    return results


def _record(paths: GatewayPaths, results: Sequence[ModelCheck]) -> None:
    state.update(
        paths.state,
        last_test={
            "at": state.now_text(),
            "results": [{"model": r.model, "ok": r.ok, "code": r.code} for r in results],
        },
    )


# --- autostart -----------------------------------------------------------------


def task_script(command: Sequence[str]) -> str:
    """PowerShell that registers the logon task for the current user only,
    without elevation, never restarting a gateway that exited (a bad token
    would otherwise look like a restart loop)."""
    arguments = " ".join('"' + part + '"' if " " in part else part for part in command[1:])
    return "\n".join(
        [
            "$ErrorActionPreference = 'Stop'",
            "$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name",
            f"$action = New-ScheduledTaskAction -Execute {quoted(command[0])} "
            f"-Argument {quoted(arguments)}",
            "$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user",
            "$principal = New-ScheduledTaskPrincipal -UserId $user "
            "-LogonType Interactive -RunLevel Limited",
            "$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries "
            "-DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) "
            "-MultipleInstances IgnoreNew",
            f"Register-ScheduledTask -TaskName {quoted(TASK_NAME)} -Action $action "
            "-Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null",
        ]
    )


def register_command(command: Sequence[str]) -> list[str]:
    return [powershell_executable(), *POWERSHELL_SWITCHES, "-Command", task_script(command)]


CommandRunner = Callable[[Sequence[str]], "subprocess.CompletedProcess[str]"]


def run_command(arguments: Sequence[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        list(arguments),
        capture_output=True,
        text=True,
        timeout=60,
        stdin=subprocess.DEVNULL,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        check=False,
    )


class RunKey:
    """HKCU\\...\\Run, the fallback when Task Scheduler refuses a logon task
    to a user without elevation. Injectable so tests never touch the registry."""

    def get(self) -> str | None:
        import winreg

        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY) as key:
                value, _kind = winreg.QueryValueEx(key, RUN_VALUE)
        except OSError:
            return None
        return value if isinstance(value, str) else None

    def set(self, command: str) -> None:
        import winreg

        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, RUN_KEY) as key:
            winreg.SetValueEx(key, RUN_VALUE, 0, winreg.REG_SZ, command)

    def delete(self) -> None:
        import winreg

        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY, 0, winreg.KEY_SET_VALUE) as key:
                winreg.DeleteValue(key, RUN_VALUE)
        except OSError:
            return


def command_line(command: Sequence[str]) -> str:
    return subprocess.list2cmdline(list(command))


def autostart_query(
    runner: CommandRunner = run_command, run_key: RunKey | None = None
) -> dict[str, object]:
    task = runner(["schtasks", "/Query", "/TN", TASK_NAME]).returncode == 0
    run = (run_key or RunKey()).get() is not None if sys.platform == "win32" else False
    return {"on": task or run, "task": task, "run_key": run}


def set_autostart(
    paths: GatewayPaths,
    on: bool,
    environ: Mapping[str, str] | None = None,
    *,
    runner: CommandRunner = run_command,
    run_key: RunKey | None = None,
) -> dict[str, object]:
    """Switch the logon start: a Task Scheduler task for the current user,
    or the user's Run key when the task is refused. Off removes both."""
    env = os.environ if environ is None else environ
    keys = run_key or RunKey()
    if not on:
        if runner(["schtasks", "/Query", "/TN", TASK_NAME]).returncode == 0:
            runner(["schtasks", "/Delete", "/TN", TASK_NAME, "/F"])
        if keys.get() is not None:
            keys.delete()
        return {"on": False, "task": False, "run_key": False}
    settings = load_settings(paths)
    refuse_unmanaged(settings, "autostart")
    python = windowless(gateway_python(paths, settings, env))
    command = [*bootstrap_command(python, paths, "start"), "--refresh-if-due"]
    registered = runner(register_command(command))
    if registered.returncode == 0:
        keys.delete()
        return {"on": True, "task": True, "run_key": False}
    keys.set(command_line(command))
    return {
        "on": True,
        "task": False,
        "run_key": True,
        "note": "Task Scheduler refused the logon task; using the user's Run key instead.",
    }
