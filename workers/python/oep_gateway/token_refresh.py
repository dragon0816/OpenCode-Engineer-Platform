"""Renew the upstream token with Windows integrated authentication.

Ported from AEP src/llm_gateway/token_refresh.py at 861d0c0. The upstream's
sign-in service answers the OIDC authorisation request with
`WWW-Authenticate: Negotiate` (SPNEGO). On a domain-joined computer Windows
already holds a Kerberos ticket from logon, so `UseDefaultCredentials`
completes the handshake silently: no password is stored, no browser is driven.

When Windows klist is available, check for a live Kerberos ticket before
contacting the upstream. Otherwise let the Negotiate handshake decide.

The service address is the scheme and host of the configured upstream. There
is no default: without an upstream the refresh reports `no_upstream`.

The PowerShell part only obtains the token and hands it back on its standard
output (a pipe this process reads, never a console or a log); this module
checks it is a readable, unexpired, new JWT before writing it to the token
file (with a .bak of the previous file). Redirects are followed one hop at a
time and Windows credentials stay on the configured HTTPS host.
"""

from __future__ import annotations

import base64
import os
import subprocess
import sys
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime

from oep_gateway import secrets_file, state
from oep_gateway.config import TOKEN_VARIABLE, GatewayPaths, GatewaySettings

RENEW_WHEN_DAYS_LEFT = 7
TOKEN_PREFIX = "OEP-TOKEN:"

EXIT_NO_TICKET = 10
EXIT_REJECTED = 11
EXIT_NO_COOKIE = 12

#: Exit codes of the script, in the words the person sees.
SCRIPT_FAILURES = {
    EXIT_NO_TICKET: (
        "no_kerberos_ticket",
        "Windows has no company domain sign-in credentials. Connect to the company network or VPN, "
        "press Win+L to lock the PC, sign back in to Windows, then select Sign in and start in OEP.",
    ),
    EXIT_REJECTED: (
        "kerberos_rejected",
        "The sign-in service rejected the Windows ticket (401). Check the site is in "
        "the Local intranet zone, then `klist purge`, sign out and in again.",
    ),
    EXIT_NO_COOKIE: (
        "no_token_issued",
        "The sign-in completed but no token was issued.",
    ),
}

# The script takes the service address and sign-in path as its only inputs and
# prints `OEP-TOKEN:<jwt>` once. Everything else goes to standard error.
REFRESH_SCRIPT = r"""
param([Parameter(Mandatory = $true)][string]$Base, [Parameter(Mandatory = $true)][string]$SignIn)
$ErrorActionPreference = 'Stop'
$systemDirectory = [Environment]::SystemDirectory
$klist = Join-Path $systemDirectory 'klist.exe'
if ([Environment]::Is64BitOperatingSystem -and -not [Environment]::Is64BitProcess) {
    $nativeKlist = Join-Path (Split-Path -Parent $systemDirectory) 'Sysnative\klist.exe'
    if (Test-Path -LiteralPath $nativeKlist -PathType Leaf) { $klist = $nativeKlist }
}
if (Test-Path -LiteralPath $klist -PathType Leaf) {
    $tickets = (& $klist 2>&1 | Out-String)
    if ($tickets -notmatch 'krbtgt/') { [Console]::Error.WriteLine('no Kerberos ticket'); exit 10 }
}
function Get-SignInRedirect([Uri]$Upstream, [Uri]$Current, [string]$Location) {
    $next = $null
    if ([Uri]::TryCreate($Current, $Location, [ref]$next) -and $next.Scheme -eq 'https' -and
        $next.IdnHost -eq $Upstream.IdnHost -and -not $next.UserInfo) { return $next }
}
Add-Type -AssemblyName System.Net.Http
$jar = New-Object System.Net.CookieContainer
$handler = New-Object System.Net.Http.HttpClientHandler
$upstream = [Uri]$Base
$handler.UseDefaultCredentials = $upstream.Scheme -eq 'https'
$handler.AllowAutoRedirect = $false
$handler.CookieContainer = $jar
$client = New-Object System.Net.Http.HttpClient($handler)
$client.Timeout = [TimeSpan]::FromSeconds(90)
$url = "$Base$SignIn"
$token = $null
try {
    for ($hop = 1; $hop -le 10; $hop++) {
        try { $response = $client.GetAsync($url).GetAwaiter().GetResult() } catch { break }
        $found = $jar.GetCookies([Uri]$Base) | Where-Object { $_.Name -eq 'token' } |
            Select-Object -First 1
        if ($found) { $token = $found.Value; break }
        if ([int]$response.StatusCode -eq 401) {
            [Console]::Error.WriteLine("401 at hop $hop"); exit 11
        }
        if ([int]$response.StatusCode -lt 300 -or [int]$response.StatusCode -ge 400 -or -not $response.Headers.Location) { break }
        $next = Get-SignInRedirect $upstream ([Uri]$url) ($response.Headers.Location.ToString())
        if (-not $next) { break }
        $url = $next.AbsoluteUri
    }
} finally { $client.Dispose() }
if (-not $token) { [Console]::Error.WriteLine('no token cookie'); exit 12 }
[Console]::Out.WriteLine('OEP-TOKEN:' + $token)
exit 0
"""


@dataclass(frozen=True)
class RefreshResult:
    ok: bool
    code: str
    message: str
    expires_at: datetime | None = None

    def to_json(self) -> dict[str, object]:
        return {
            "ok": self.ok,
            "code": self.code,
            "message": self.message,
            "expires_at": self.expires_at.isoformat(timespec="seconds")
            if self.expires_at
            else None,
        }


Runner = Callable[[Sequence[str], float], "subprocess.CompletedProcess[str]"]


def powershell_executable() -> str:
    root = os.environ.get("SystemRoot", "")
    candidate = os.path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    return candidate if root and os.path.isfile(candidate) else "powershell.exe"


#: Every PowerShell OEP's gateway starts uses these switches.
POWERSHELL_SWITCHES = ("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass")


def run_powershell(arguments: Sequence[str], timeout: float) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        list(arguments),
        capture_output=True,
        text=True,
        timeout=timeout,
        stdin=subprocess.DEVNULL,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        check=False,
    )


def quoted(text: str) -> str:
    return "'" + text.replace("'", "''") + "'"


def script_command(service: str, sign_in_path: str) -> list[str]:
    encoded = base64.b64encode(
        ("& {" + REFRESH_SCRIPT + "} -Base " + quoted(service) + " -SignIn " + quoted(sign_in_path))
        .encode("utf-16-le")
    ).decode("ascii")
    return [powershell_executable(), *POWERSHELL_SWITCHES, "-EncodedCommand", encoded]


def service_of(settings: GatewaySettings) -> str:
    """The sign-in site of the upstream: its scheme and host, or empty."""
    scheme, _, rest = settings.upstream.partition("://")
    return f"{scheme}://{rest.split('/', 1)[0]}" if rest else ""


def refresh(
    paths: GatewayPaths,
    settings: GatewaySettings,
    *,
    force: bool = False,
    renew_when_days_left: float = RENEW_WHEN_DAYS_LEFT,
    runner: Runner = run_powershell,
    platform: str = sys.platform,
    now: datetime | None = None,
) -> RefreshResult:
    if not settings.managed:
        return RefreshResult(
            False,
            "not_managed",
            "This gateway's token file is managed outside OEP; renew it there.",
        )
    service = service_of(settings)
    if not service:
        return _failed(paths, "no_upstream", "The upstream address is not configured yet.")
    current_time = now or datetime.now(UTC)
    target = settings.secrets_path(paths)
    current = secrets_file.read(target).get(TOKEN_VARIABLE, "")
    info = secrets_file.token_info(current)
    left = info.days_left(current_time)
    if not force and left is not None and left > renew_when_days_left:
        return RefreshResult(
            True,
            "not_due",
            f"The token is valid for {left:.0f} more days; it renews at "
            f"{renew_when_days_left:.0f}.",
            info.expires_at,
        )
    if platform != "win32":
        return _failed(paths, "not_windows", "Token refresh uses Windows sign-in; not Windows.")
    try:
        completed = runner(script_command(service, settings.sign_in_path), 120.0)
    except (OSError, subprocess.TimeoutExpired):
        return _failed(paths, "script_failed", "The sign-in script did not finish.")
    if completed.returncode != 0:
        code, message = SCRIPT_FAILURES.get(
            completed.returncode,
            ("script_failed", f"The sign-in script failed (exit {completed.returncode})."),
        )
        return _failed(paths, code, message)
    received = next(
        (
            line[len(TOKEN_PREFIX) :].strip()
            for line in completed.stdout.splitlines()
            if line.startswith(TOKEN_PREFIX)
        ),
        "",
    )
    new = secrets_file.token_info(received)
    if not new.readable or new.expires_at is None:
        return _failed(paths, "unreadable_token", "The value received is not a readable JWT.")
    if new.expired(current_time):
        return _failed(paths, "expired_token", "The token received has already expired.")
    if received == current:
        state.update(paths.state, last_refresh_at=state.now_text(), last_refresh_error=None)
        return RefreshResult(
            True, "unchanged", "The service returned the same token.", new.expires_at
        )
    secrets_file.set_value(target, TOKEN_VARIABLE, received)
    state.update(paths.state, last_refresh_at=state.now_text(), last_refresh_error=None)
    return RefreshResult(True, "renewed", "The token was renewed.", new.expires_at)


def _failed(paths: GatewayPaths, code: str, message: str) -> RefreshResult:
    state.update(paths.state, last_refresh_error=code, last_refresh_failed_at=state.now_text())
    return RefreshResult(False, code, message)
