"""Renew the upstream token with Windows integrated authentication.

The upstream's sign-in path redirects to its identity provider, usually a
sibling host under the same parent domain, which answers the OIDC
authorisation request with Negotiate (SPNEGO). Windows uses the credentials from logon through SSPI. A script file provides
compatibility when SSPI is unavailable or a server or proxy rejects the
native exchange. A validated token replaces the previous version on disk.
"""

from __future__ import annotations

import locale
import os
import re
import subprocess
import sys
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from oep_gateway import negotiate, secrets_file, state
from oep_gateway.config import TOKEN_VARIABLE, GatewayPaths, GatewaySettings

RENEW_WHEN_DAYS_LEFT = 7
TOKEN_PREFIX = "OEP-TOKEN:"
BLOCKED = "blocked-by-security-software"
BLOCKED_MESSAGE = "Security software blocked an OEP background task. Ask your IT team to review the block or update OEP."

EXIT_NO_TICKET = 10

#: Exit codes of the script, in the words the person sees.
SCRIPT_FAILURES = {
    EXIT_NO_TICKET: (
        "no_kerberos_ticket",
        "Windows has no company domain sign-in credentials. Connect to the company network or VPN, "
        "press Win+L to lock the PC, sign back in to Windows, then select Sign in and start in OEP.",
    ),
    negotiate.EXIT_REJECTED: (
        "kerberos_rejected",
        "The sign-in service rejected the Windows ticket (401). Check the site is in "
        "the Local intranet zone, then `klist purge`, sign out and in again.",
    ),
    negotiate.EXIT_NO_COOKIE: (
        "no_token_issued",
        "The sign-in completed but no token was issued.",
    ),
    negotiate.EXIT_TLS: (
        "sign_in_tls_failed",
        "Windows sign-in could not establish a trusted TLS connection to the upstream.",
    ),
    negotiate.EXIT_HTTPS_REQUIRED: (
        "sign_in_https_required",
        "Windows sign-in requires an HTTPS upstream address.",
    ),
    negotiate.EXIT_PROXY: (
        "sign_in_proxy_failed",
        "Windows sign-in could not connect through the system proxy.",
    ),
    negotiate.EXIT_REDIRECT_BLOCKED: (
        "redirect_blocked",
        "Windows sign-in stopped at a redirect it may not follow",
    ),
    negotiate.EXIT_NO_NEGOTIATE: (
        "negotiate_not_offered",
        "No sign-in host offered Windows integrated sign-in (Negotiate).",
    ),
}
REFUSED_PREFIX = "OEP-REFUSED:"

@dataclass(frozen=True)
class RefreshResult:
    ok: bool
    code: str
    message: str
    expires_at: datetime | None = None
    #: For redirect_blocked, the refused hop's class (negotiate.REFUSED_CLASSES), never its URL.
    detail: str | None = None

    def to_json(self) -> dict[str, object]:
        return {
            "ok": self.ok,
            "code": self.code,
            "message": self.message,
            "expires_at": self.expires_at.isoformat(timespec="seconds")
            if self.expires_at
            else None,
            **({"detail": self.detail} if self.detail else {}),
        }


Runner = Callable[[Sequence[str], float], "subprocess.CompletedProcess[str]"]


def powershell_executable() -> str:
    root = os.environ.get("SystemRoot", "")
    candidate = os.path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    return candidate if root and os.path.isfile(candidate) else "powershell.exe"


#: Every PowerShell OEP's gateway starts uses these switches.
POWERSHELL_SWITCHES = ("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "RemoteSigned")


def run_powershell(arguments: Sequence[str], timeout: float) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        list(arguments),
        capture_output=True,
        encoding=locale.getencoding(),
        errors="replace",
        timeout=timeout,
        stdin=subprocess.DEVNULL,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        check=False,
    )


def script_command(service: str, sign_in_path: str) -> list[str]:
    return [powershell_executable(), *POWERSHELL_SWITCHES, "-File",
            str(Path(__file__).with_name("refresh-token.ps1")), "-Base", service, "-SignIn", sign_in_path]


def security_blocked(error: str, launch_code: int | None = None) -> bool:
    # These include Win32, HRESULT and NTSTATUS forms of launch/access denials.
    if launch_code is not None:
        status = launch_code & 0xFFFFFFFF
        if status & 0xFFFF0000 == 0x80070000:
            status &= 0xFFFF
        if status in {5, 225, 226, 577, 1260, 0xC0000022, 0xC0000428, 0xC0000906, 0xC0000907}:
            return True
    return re.search(
        r"contains a virus|virus (?:was )?detected|potentially unwanted|"
        r"blocked by (?:the )?anti.?virus|防毒軟體.*(?:封鎖|阻擋)",
        " ".join(error.split()), re.IGNORECASE,
    ) is not None


class SecurityBlock(OSError):
    pass


def check_ticket(runner: Runner) -> int:
    root = os.environ.get("SystemRoot")
    if not root:
        return 0
    for folder in ("Sysnative", "System32"):
        executable = Path(root, folder, "klist.exe")
        if executable.is_file():
            result = runner([str(executable)], 15.0)
            if security_blocked(result.stderr + " " + result.stdout):
                raise SecurityBlock()
            if result.returncode == 0 and "krbtgt/" not in result.stdout.replace("\0", "").lower():
                return EXIT_NO_TICKET
            break
    return 0


def load_sspi():
    import sspi
    return sspi


def compatibility_token(service: str, sign_in_path: str, runner: Runner, timeout: float) -> tuple[int, str]:
    completed = runner(script_command(service, sign_in_path), timeout)
    prefix = TOKEN_PREFIX if not completed.returncode else REFUSED_PREFIX
    value = next((line[len(prefix):].strip() for line in completed.stdout.splitlines()
                  if line.startswith(prefix)), "")
    if not completed.returncode:
        return 0, value
    if security_blocked(completed.stderr):
        raise SecurityBlock()
    if completed.returncode == negotiate.EXIT_REDIRECT_BLOCKED:
        return completed.returncode, value if value in negotiate.REFUSED_CLASSES else ""
    return completed.returncode, ""


def acquire(service: str, sign_in_path: str, runner: Runner) -> tuple[int, str]:
    ticket = check_ticket(runner)
    if ticket:
        return ticket, ""
    try:
        sspi = load_sspi()
    except ImportError:
        return compatibility_token(service, sign_in_path, runner, 120.0)
    result, value = negotiate.get_token(service, sign_in_path, sspi)
    # The script retries with .NET, which also handles a proxy or server that rejected the native
    # exchange, and NTLM when no host offered Negotiate. A redirect it may not follow is the same there.
    if result in {negotiate.EXIT_REJECTED, negotiate.EXIT_PROXY, negotiate.EXIT_NO_NEGOTIATE}:
        fallback, value_from_script = compatibility_token(service, sign_in_path, runner, 45.0)
        return (result, "") if fallback == negotiate.EXIT_NO_COOKIE else (fallback, value_from_script)
    return result, value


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
    if not service.lower().startswith("https://"):
        return _failed(paths, *SCRIPT_FAILURES[negotiate.EXIT_HTTPS_REQUIRED])
    if platform != "win32":
        return _failed(paths, "not_windows", "Token refresh uses Windows sign-in; not Windows.")
    try:
        result, received = acquire(service, settings.sign_in_path, runner)
    except OSError as error:
        if isinstance(error, SecurityBlock) or security_blocked(str(error), getattr(error, "winerror", None)):
            return _failed(paths, BLOCKED, BLOCKED_MESSAGE)
        return _failed(paths, "script_failed", "Windows sign-in did not finish.")
    except subprocess.TimeoutExpired:
        return _failed(paths, "script_failed", "Windows sign-in timed out.")
    if result == negotiate.EXIT_REDIRECT_BLOCKED:
        refused = received if received in negotiate.REFUSED_CLASSES else "unknown"
        code, message = SCRIPT_FAILURES[result]
        return _failed(paths, code, f"{message} ({refused}).", refused)
    if result:
        code, message = SCRIPT_FAILURES.get(result, ("script_failed", f"Windows sign-in failed (exit {result})."))
        return _failed(paths, code, message)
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


def _failed(paths: GatewayPaths, code: str, message: str, detail: str | None = None) -> RefreshResult:
    state.update(paths.state, last_refresh_error=code, last_refresh_failed_at=state.now_text())
    return RefreshResult(False, code, message, detail=detail)
