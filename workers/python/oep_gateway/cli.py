"""`oep_gateway_run.py [--home H] <command>`: what OEP setup and Settings call.

Ported from AEP src/llm_gateway/cli.py at 861d0c0. Every command prints one
JSON object on standard output and never a token or key value.

    init [--settings-json F] [--python P] [--version V] [--force]
                                write gateway.json + litellm-config.yaml,
                                generate the local key once, write handoff.json
    set [--upstream U] [--models a,b] [--default-model M] [--allow-lan on|off]
    status                      serving / starting / stopped, token expiry
    start [--wait N] | stop | restart [--wait N]
    test [--model M ...]        list models, ask each for "OK"
    refresh-token [--force] [--restart]
                                renew the upstream token (Windows sign-in)
    autostart --on | --off      logon start for the current user
    launch [--port N] [--refresh-if-due]
                                run the gateway in this process
"""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Sequence
from dataclasses import replace
from pathlib import Path

from oep_gateway import control, launcher, secrets_file, token_refresh
from oep_gateway.config import (
    GatewayConfigError,
    GatewayModel,
    GatewayPaths,
    GatewaySettings,
    TOKEN_VARIABLE,
    default_home,
    init_home,
    load_settings,
    save_settings,
    write_handoff,
)


def emit(data: dict[str, object]) -> None:
    print(json.dumps(data, sort_keys=True), flush=True)


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(prog="oep_gateway")
    root.add_argument("--home", default=None, help="the gateway home folder")
    actions = root.add_subparsers(dest="action", required=True)
    init = actions.add_parser("init")
    init.add_argument("--settings-json", help="gateway.json values from oep-gateway.json")
    init.add_argument("--python", help="the gateway runtime's python.exe")
    init.add_argument("--version", default="", help="the OEP version that installed it")
    init.add_argument("--force", action="store_true", help="render the configuration again")
    changed = actions.add_parser("set")
    changed.add_argument("--upstream")
    changed.add_argument("--models", help="comma-separated model names")
    changed.add_argument("--default-model")
    changed.add_argument("--port", type=int)
    changed.add_argument("--allow-lan", choices=("on", "off"))
    changed.add_argument("--import-settings")
    changed.add_argument("--upstream-token-file")
    changed.add_argument("--upstream-token-name")
    actions.add_parser("status")
    for name in ("start", "restart"):
        started = actions.add_parser(name)
        started.add_argument("--wait", type=float, default=0.0)
    actions.add_parser("stop")
    tested = actions.add_parser("test")
    tested.add_argument("--model", action="append")
    refreshed = actions.add_parser("refresh-token")
    refreshed.add_argument("--force", action="store_true")
    refreshed.add_argument("--restart", action="store_true")
    auto = actions.add_parser("autostart")
    group = auto.add_mutually_exclusive_group(required=True)
    group.add_argument("--on", action="store_true")
    group.add_argument("--off", action="store_true")
    launch = actions.add_parser("launch")
    launch.add_argument("--port", type=int)
    launch.add_argument("--refresh-if-due", action="store_true")
    return root


def settings_from_file(path: str, previous: GatewaySettings) -> GatewaySettings:
    data = json.loads(Path(path).read_text(encoding="utf-8-sig"))
    if not isinstance(data, dict):
        raise GatewayConfigError("the settings file must hold an object")
    merged = {**previous.to_json(), **data}
    return GatewaySettings.from_json(merged)


def changed_settings(args: argparse.Namespace, current: GatewaySettings) -> GatewaySettings:
    updates: dict[str, object] = {}
    if args.upstream is not None:
        updates["upstream"] = args.upstream.strip()
    if args.models is not None:
        names = [name.strip() for name in args.models.split(",") if name.strip()]
        updates["models"] = tuple(GatewayModel(name, name) for name in names)
        if args.default_model is None:
            updates["default_model"] = names[0] if names else ""
    if args.default_model is not None:
        updates["default_model"] = args.default_model.strip()
    if args.port is not None:
        updates["port"] = args.port
    if args.allow_lan is not None:
        updates["allow_lan"] = args.allow_lan == "on"
    return replace(current, **updates)  # type: ignore[arg-type]


def run(args: argparse.Namespace) -> int:
    paths = GatewayPaths(default_home() if args.home is None else Path(args.home))
    action = args.action
    if action == "launch":
        forwarded = ["--home", str(paths.home)]
        if args.port:
            forwarded += ["--port", str(args.port)]
        if args.refresh_if_due:
            forwarded.append("--refresh-if-due")
        return launcher.main(forwarded)
    if action == "init":
        previous = load_settings(paths)
        settings = settings_from_file(args.settings_json, previous) if args.settings_json else None
        if args.python:
            settings = replace(settings or previous, python=args.python)
        written = init_home(paths, settings, force=args.force)
        current = load_settings(paths)
        generated = current.managed and secrets_file.ensure_master_key(current.secrets_path(paths))
        if current.managed:
            write_handoff(paths, current, args.version or "0.0.0")
        emit({"ok": True, "written": [path.name for path in written], "key_generated": generated,
              "configured": current.configured})
        return 0
    if action == "set":
        current = load_settings(paths)
        if args.import_settings:
            updated = settings_from_file(args.import_settings, current)
            if (not current.managed or current.configured or not updated.configured
                    or (current.upstream and current.upstream != updated.upstream)
                    or (current.models and current.models != updated.models)):
                emit({"ok": False, "code": "config"})
                return 1
            if not updated.secrets_file and args.upstream_token_file and args.upstream_token_name:
                try:
                    token = secrets_file.read(Path(args.upstream_token_file)).get(args.upstream_token_name)
                except (OSError, UnicodeError):
                    token = None
                if token and not any(char.isspace() for char in token):
                    secrets_file.set_value(paths.secrets, TOKEN_VARIABLE, token)
        else:
            updated = changed_settings(args, current)
        if not updated.configured:
            save_settings(paths, updated)
        init_home(paths, updated if updated.configured else None, force=updated.configured)
        if updated.managed:
            write_handoff(paths, updated, "0.0.0" if not paths.handoff.exists() else _version(paths))
        token_info = secrets_file.token_info(secrets_file.read(updated.secrets_path(paths)).get(TOKEN_VARIABLE))
        emit({"ok": True, "configured": updated.configured, "allow_lan": updated.allow_lan, "token": token_info.to_json()})
        return 0
    if action == "status":
        emit({"ok": True, **control.status(paths, autostart_query=_autostart_query).to_json()})
        return 0
    if action == "start":
        emit({"ok": True, **control.start(paths, wait_seconds=args.wait).to_json()})
        return 0
    if action == "stop":
        emit({"ok": True, **control.stop(paths).to_json()})
        return 0
    if action == "restart":
        control.stop(paths)
        emit({"ok": True, **control.start(paths, wait_seconds=args.wait).to_json()})
        return 0
    if action == "test":
        results = control.test(paths, models=args.model)
        emit({"ok": all(result.ok for result in results), "results": [r.to_json() for r in results]})
        return 0
    if action == "refresh-token":
        settings = load_settings(paths)
        result = token_refresh.refresh(paths, settings, force=args.force)
        if result.ok and args.restart and settings.configured:
            current = control.status(paths)
            if result.code == "renewed" and current.ours:
                control.stop(paths)
            control.start(paths, wait_seconds=30.0)
        emit(result.to_json())
        return 0 if result.ok else 1
    if action == "autostart":
        emit({"ok": True, **control.set_autostart(paths, bool(args.on))})
        return 0
    raise GatewayConfigError(f"unknown action {action}")


def _version(paths: GatewayPaths) -> str:
    try:
        data = json.loads(paths.handoff.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return "0.0.0"
    version = data.get("version") if isinstance(data, dict) else None
    return version if isinstance(version, str) and version else "0.0.0"


def _autostart_query() -> dict[str, object]:
    if sys.platform != "win32":
        return {}
    try:
        return control.autostart_query()
    except OSError:
        return {}


def main(argv: Sequence[str] | None = None) -> int:
    args = parser().parse_args(argv)
    try:
        return run(args)
    except control.GatewayControlError as error:
        emit({"ok": False, "code": error.code})
        return 1
    except GatewayConfigError as error:
        emit({"ok": False, "code": "config", "detail": str(error)[:300]})
        return 1
    except (OSError, ValueError):
        emit({"ok": False, "code": "failed"})
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
