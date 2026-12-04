"""Read the packaged WinHTTP helper's proxy settings for gateway HTTPS."""

from __future__ import annotations

import fnmatch
import hashlib
import ipaddress
import json
import re
import subprocess
from pathlib import Path
from urllib.parse import urlsplit


class ProxyUnavailable(OSError):
    pass


def bypassed(host: str, bypass: str) -> bool:
    try:
        if ipaddress.ip_address(host).is_loopback:
            return True
    except ValueError:
        if host == "localhost" or host.endswith(".localhost"):
            return True
    return any(
        (rule == "<local>" and "." not in host and ":" not in host)
        or (not rule.startswith("<") and fnmatch.fnmatchcase(host, rule))
        for rule in re.split(r"[;,\s]+", bypass.lower()) if rule
    )


def proxies(value: str) -> tuple[tuple[str, int] | None, ...]:
    """Interpret a WinHTTP proxy list for HTTPS. None is an explicit DIRECT route."""
    entries = re.findall(r"(?:(?:HTTPS?|SOCKS[45]?|PROXY)\s+)?[^;\s]+", value, re.I)
    if any("=" in entry for entry in entries):
        entries = [entry.split("=", 1)[1] for entry in entries if entry.lower().startswith("https=")]
    routes = []
    for entry in entries:
        if entry.upper() == "DIRECT":
            routes.append(None)
            break
        parts = entry.split(maxsplit=1)
        if len(parts) == 2 and parts[0].upper() not in {"HTTP", "PROXY"}:
            continue
        candidate = parts[-1]
        parsed = urlsplit(candidate if "://" in candidate else "http://" + candidate)
        if parsed.scheme != "http" or not parsed.hostname or parsed.username is not None:
            continue
        if parsed.path not in ("", "/") or parsed.query or parsed.fragment:
            continue
        port = parsed.port if parsed.port is not None else 80
        if port > 0:
            routes.append((parsed.hostname, port))
    if entries and not routes:
        raise ProxyUnavailable()
    return tuple(routes) or (None,)


def helper_reply(helper: Path, **payload) -> dict:
    completed = subprocess.run(
        [str(helper)], input=json.dumps({"id": 1, **payload}) + "\n", capture_output=True,
        encoding="utf-8", errors="strict", timeout=10, check=True,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    for line in completed.stdout.splitlines():
        reply = json.loads(line)
        if isinstance(reply, dict) and reply.get("id") == 1:
            return reply
    raise ProxyUnavailable()


def system_routes(url: str, runtime: Path | None = None) -> tuple[tuple[str, int] | None, ...]:
    runtime = runtime or Path(__file__).resolve().parent.parent
    target = runtime / "oep-system-proxy.exe"
    digest = target.with_suffix(".sha256")
    host = urlsplit(url).hostname or ""
    if bypassed(host, ""):
        return (None,)
    if not target.exists() and not digest.exists():
        if (runtime / "runtime.json").is_file():
            raise ProxyUnavailable()
        return (None,)
    try:
        if hashlib.sha256(target.read_bytes()).hexdigest() != digest.read_text(encoding="ascii").strip():
            raise ProxyUnavailable()
        config = helper_reply(target, op="config")
        pac = config.get("autoConfigUrl")
        detect = bool(config.get("autoDetect"))
        if pac or detect:
            auto = helper_reply(target, op="auto", url=url, pac=pac or "", detect=detect)
            if isinstance(auto.get("list"), str):
                return (None,) if bypassed(host, auto.get("bypass") or "") else proxies(auto["list"])
        if config.get("error"):
            raise ProxyUnavailable()
        if bypassed(host, config.get("bypass") or ""):
            return (None,)
        configured = config.get("proxy") or ""
        if not configured and (pac or detect or config.get("read") is False):
            raise ProxyUnavailable()
        return proxies(configured)
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        raise ProxyUnavailable() from exc
