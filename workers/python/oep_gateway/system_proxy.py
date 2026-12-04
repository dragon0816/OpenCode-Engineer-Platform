"""Read the Windows proxy settings (WinHTTP) for gateway HTTPS."""

from __future__ import annotations

import fnmatch
import ipaddress
import re
import sys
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


def helper_reply(**payload) -> dict:
    """Ask WinHTTP, in this process, for the Internet Options ("config") or the PAC or WPAD answer for one URL ("auto").

    The gateway used to start OEP's own WinHTTP program for this. Company antivirus quarantines an unsigned program, so
    the same two Windows calls are made here through ctypes. The replies keep the shape that program gave.
    """
    import ctypes
    from ctypes import wintypes

    class Settings(ctypes.Structure):
        _fields_ = [("detect", wintypes.BOOL), ("pac", wintypes.LPVOID), ("proxy", wintypes.LPVOID),
                    ("bypass", wintypes.LPVOID)]

    class Options(ctypes.Structure):
        _fields_ = [("flags", wintypes.DWORD), ("detect_flags", wintypes.DWORD), ("pac", wintypes.LPCWSTR),
                    ("reserved", wintypes.LPVOID), ("reserved_size", wintypes.DWORD), ("auto_logon", wintypes.BOOL)]

    class Info(ctypes.Structure):
        _fields_ = [("access", wintypes.DWORD), ("proxy", wintypes.LPVOID), ("bypass", wintypes.LPVOID)]

    winhttp = ctypes.WinDLL("winhttp", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.GlobalFree.argtypes = [wintypes.LPVOID]
    kernel32.GlobalFree.restype = wintypes.LPVOID

    def take(pointer):
        if not pointer:
            return None
        value = ctypes.wstring_at(pointer)
        kernel32.GlobalFree(pointer)
        return value

    if payload.get("op") == "config":
        settings = Settings()
        winhttp.WinHttpGetIEProxyConfigForCurrentUser.argtypes = [ctypes.POINTER(Settings)]
        winhttp.WinHttpGetIEProxyConfigForCurrentUser.restype = wintypes.BOOL
        read = bool(winhttp.WinHttpGetIEProxyConfigForCurrentUser(ctypes.byref(settings)))
        return {"read": read, "autoDetect": bool(settings.detect), "autoConfigUrl": take(settings.pac),
                "proxy": take(settings.proxy), "bypass": take(settings.bypass)}
    if payload.get("op") != "auto":
        raise ProxyUnavailable()
    winhttp.WinHttpOpen.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD]
    winhttp.WinHttpOpen.restype = wintypes.LPVOID
    winhttp.WinHttpSetTimeouts.argtypes = [wintypes.LPVOID] + [ctypes.c_int] * 4
    winhttp.WinHttpCloseHandle.argtypes = [wintypes.LPVOID]
    winhttp.WinHttpGetProxyForUrl.argtypes = [wintypes.LPVOID, wintypes.LPCWSTR, ctypes.POINTER(Options), ctypes.POINTER(Info)]
    winhttp.WinHttpGetProxyForUrl.restype = wintypes.BOOL
    # No proxy for the session itself: it only fetches and runs the PAC script.
    session = winhttp.WinHttpOpen("OEP", 1, None, None, 0)
    if not session:
        return {"error": "winhttp-%d" % ctypes.get_last_error()}
    try:
        winhttp.WinHttpSetTimeouts(session, 4000, 4000, 4000, 4000)
        options = Options(auto_logon=1)
        if payload.get("pac"):
            options.flags |= 2
            options.pac = payload["pac"]
        if payload.get("detect"):
            options.flags |= 1
            options.detect_flags = 3
        info = Info()
        if not winhttp.WinHttpGetProxyForUrl(session, payload["url"], ctypes.byref(options), ctypes.byref(info)):
            return {"error": "winhttp-%d" % ctypes.get_last_error()}
        proxy, bypass = take(info.proxy), take(info.bypass)
        return {"list": proxy if info.access == 3 else "DIRECT", "bypass": bypass}
    finally:
        winhttp.WinHttpCloseHandle(session)


def system_routes(url: str) -> tuple[tuple[str, int] | None, ...]:
    host = urlsplit(url).hostname or ""
    if bypassed(host, "") or sys.platform != "win32":
        return (None,)
    try:
        config = helper_reply(op="config")
        pac = config.get("autoConfigUrl")
        detect = bool(config.get("autoDetect"))
        if pac or detect:
            auto = helper_reply(op="auto", url=url, pac=pac or "", detect=detect)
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
    except (OSError, ValueError, AttributeError) as exc:
        raise ProxyUnavailable() from exc
