"""`oep_gateway_run.py [--home H] <command>`: what OEP setup and Settings call.

Ported from AEP src/llm_gateway/cli.py at 861d0c0. Every command prints one
JSON object on standard output and never a token or key value.

    init [--settings-json F] [--python P] [--version V] [--force]
                                write gateway.json + litellm-config.yaml,
                                generate the LAN key if needed, write handoff.json
    set [--upstream U] [--models a,b] [--default-model M] [--allow-lan on|off]
    status                      serving / starting / stopped, token expiry
    sync                        update generated config from valid gateway.json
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
    MASTER_KEY_VARIABLE,
    load_settings,
    repairable_settings,
    read_launch_config,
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
    init.add_argument("--settings-only", action="store_true", help="write settings before synchronizing derived files")
    init.add_argument("--upstream-token-file")
    init.add_argument("--upstream-token-name")
    changed = actions.add_parser("set")
    changed.add_argument("--upstream")
    changed.add_argument("--models", help="comma-separated model names")
    changed.add_argument("--default-model")
    changed.add_argument("--port", type=int)
    changed.add_argument("--allow-lan", choices=("on", "off"))
    changed.add_argument("--import-settings")
    changed.add_argument("--upstream-token-file")
    changed.add_argument("--upstream-token-name")
    actions.add_parser("status").add_argument("--quick", action="store_true")
    actions.add_parser("sync")
    actions.add_parser("verify-models")
    for name in ("start", "restart"):
        started = actions.add_parser(name)
        started.add_argument("--wait", type=float, default=0.0)
        if name == "start":
            started.add_argument("--refresh-if-due", action="store_true")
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
    if "models" in data and "default_model" not in data:
        merged.pop("default_model", None)
    return GatewaySettings.from_json(merged)


def import_token(paths: GatewayPaths, settings: GatewaySettings, file: str | None, name: str | None) -> bool:
    if settings.secrets_file or not file or not name:
        return False
    try:
        token = secrets_file.read(Path(file)).get(name)
    except (OSError, UnicodeError):
        return False
    if token and not any(char.isspace() for char in token):
        secrets_file.set_value(paths.secrets, TOKEN_VARIABLE, token)
        return True
    return False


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


def emit_start(result: control.GatewayStatus) -> int:
    issue = result.issue and result.issue["code"]
    failed = result.state == "stopped" or issue == "port-in-use"
    details = {"code": issue, "log_file": "logs/gateway.log"} if failed else {}
    if result.issue and issue == "crashed":
        summaries = {
            "address-in-use": "The listener could not open its port.",
            "runtime-patch": "The LiteLLM compatibility patch failed.",
            "runtime-import": "The gateway could not import a required component.",
            "runtime-launch": "Python could not start the gateway process.",
            "output-encoding": "UnicodeEncodeError while writing startup output.",
            "invalid-yaml": "LiteLLM could not read the generated configuration.",
            "startup-error": "The gateway logged an application startup error.",
        }
        details["log_summary"] = summaries.get(str(result.issue.get("summary")), "The gateway process exited before it was ready.")
    emit({"ok": not failed, **result.to_json(), **details})
    return 1 if failed else 0


def run(args: argparse.Namespace) -> int:
    paths = GatewayPaths(default_home() if args.home is None else Path(args.home))
    action = args.action
    if action == "launch":
        # Existing logon registrations point directly at the windowless executable.
        if args.refresh_if_due and args.port is None and Path(sys.executable).name.lower() == "pythonw.exe":
            return emit_start(control.start(paths, refresh_if_due=True))
        forwarded = ["--home", str(paths.home)]
        if args.port:
            forwarded += ["--port", str(args.port)]
        if args.refresh_if_due:
            forwarded.append("--refresh-if-due")
        return launcher.main(forwarded)
    if action == "init":
        previous, invalid = repairable_settings(paths) if args.force else (load_settings(paths), False)
        settings = settings_from_file(args.settings_json, previous) if args.settings_json else None
        if args.python:
            settings = replace(settings or previous, python=args.python)
        if settings is None and invalid:
            settings = previous
        target = settings or previous
        different_upstream = previous.upstream != target.upstream
        discarded_token = False
        if target.managed and not target.secrets_file and different_upstream:
            # An orphaned credential has no established upstream. Clear it before publishing the new settings.
            if secrets_file.read(paths.secrets).get(TOKEN_VARIABLE):
                secrets_file.set_value(paths.secrets, TOKEN_VARIABLE, "")
                discarded_token = True
        written = init_home(paths, settings, force=args.force, render=not args.settings_only)
        current = load_settings(paths)
        imported = current.managed and import_token(paths, current, args.upstream_token_file, args.upstream_token_name)
        generated = current.managed and current.allow_lan and secrets_file.ensure_master_key(current.secrets_path(paths))
        if current.managed:
            write_handoff(paths, current, args.version or "0.0.0")
        emit({"ok": True, "written": [path.name for path in written], "key_generated": generated,
              "configured": current.configured,
              "upstream_changed": different_upstream and bool(previous.upstream or discarded_token) and not imported})
        return 0
    if action == "set":
        current = load_settings(paths) if args.import_settings else repairable_settings(paths)[0]
        if args.import_settings:
            updated = settings_from_file(args.import_settings, current)
            if (not current.managed or current.configured or not updated.configured
                    or (current.upstream and current.upstream != updated.upstream)
                    or (current.models and current.models != updated.models)):
                emit({"ok": False, "code": "config"})
                return 1
            import_token(paths, updated, args.upstream_token_file, args.upstream_token_name)
        else:
            updated = changed_settings(args, current)
        if updated.managed and updated.allow_lan:
            if current.allow_lan or updated.secrets_file:
                secrets_file.ensure_master_key(updated.secrets_path(paths))
            else:
                secrets_file.set_value(updated.secrets_path(paths), MASTER_KEY_VARIABLE, secrets_file.new_master_key())
        if not updated.configured:
            save_settings(paths, updated)
        init_home(paths, updated if updated.configured else None, force=updated.configured)
        if updated.managed:
            write_handoff(paths, updated)
        token_info = secrets_file.token_info(secrets_file.read(updated.secrets_path(paths)).get(TOKEN_VARIABLE))
        emit({"ok": True, "configured": updated.configured, "allow_lan": updated.allow_lan, "token": token_info.to_json()})
        return 0
    if action == "status":
        emit({"ok": True, **control.status(paths, autostart_query=None if args.quick else _autostart_query).to_json()})
        return 0
    if action == "sync":
        settings = load_settings(paths)
        control.refuse_unmanaged(settings, "synchronize")
        if settings.allow_lan:
            secrets_file.ensure_master_key(settings.secrets_path(paths))
        read_launch_config(paths, settings)
        token = secrets_file.token_info(secrets_file.read(settings.secrets_path(paths)).get(TOKEN_VARIABLE))
        emit({"ok": True, "token": token.to_json()})
        return 0
    if action == "verify-models":
        result = control.verify_models(paths)
        emit(result)
        return 0 if result["ok"] else 1
    if action == "start":
        return emit_start(control.start(paths, wait_seconds=args.wait, refresh_if_due=args.refresh_if_due))
    if action == "stop":
        emit({"ok": True, **control.stop(paths).to_json()})
        return 0
    if action == "restart":
        control.stop(paths)
        return emit_start(control.start(paths, wait_seconds=args.wait))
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
