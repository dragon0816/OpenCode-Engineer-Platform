"""Run the gateway: `oep_gateway_run.py launch [--home DIR] [--port N]`.

Ported from AEP src/llm_gateway/launcher.py at 861d0c0. In one process: load
the token file into this process only, refuse an expired token or a
configuration holding a secret, exit quietly when the port is already served
(a second logon, a manual start), apply the streaming patch, and start
LiteLLM's proxy on 127.0.0.1, or on all addresses when LAN access is allowed.

LiteLLM is configured offline: without `LITELLM_LOCAL_MODEL_COST_MAP` it first
fetches its model cost map from raw.githubusercontent.com, which fails behind
a TLS-intercepting proxy only after a long timeout. These variables are set
before LiteLLM is imported, because that fetch happens at `import litellm`.
"""

from __future__ import annotations

import argparse
import importlib
import importlib.metadata
import logging
import os
import socket
import sys
from collections.abc import Callable, MutableMapping, Sequence
from hmac import compare_digest
from pathlib import Path

from oep_gateway import (
    ALL_ADDRESSES,
    LOOPBACK,
    PINNED_LITELLM_VERSION,
    patch,
    secrets_file,
    state,
    token_refresh,
)
from oep_gateway.config import (
    MASTER_KEY_VARIABLE,
    TOKEN_VARIABLE,
    GatewayConfigError,
    GatewayPaths,
    default_home,
    load_settings,
    read_launch_config,
    validate_config_text,
)

#: Remote fetches LiteLLM makes at import or startup, each replaced by the
#: copy it ships. Set only where the person has not set them.
OFFLINE_ENVIRONMENT = {
    "LITELLM_LOCAL_MODEL_COST_MAP": "True",
    "LITELLM_LOCAL_ANTHROPIC_BETA_HEADERS": "True",
    "LITELLM_LOCAL_BLOG_POSTS": "True",
    "LITELLM_LOCAL_POLICY_TEMPLATES": "True",
    # No admin UI or Swagger page on a personal gateway.
    "DISABLE_ADMIN_UI": "True",
    "NO_DOCS": "True",
}

EXIT_ALREADY_SERVED = 0
EXIT_NOT_READY = 2
EXIT_PATCH = 3


def offline_environment(environ: MutableMapping[str, str]) -> None:
    for name, value in OFFLINE_ENVIRONMENT.items():
        environ.setdefault(name, value)


def port_in_use(port: int, host: str = LOOPBACK, timeout: float = 0.5) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def litellm_version() -> str | None:
    try:
        return importlib.metadata.version("litellm")
    except importlib.metadata.PackageNotFoundError:
        return None


def prepare(
    paths: GatewayPaths,
    port: int | None,
    environ: MutableMapping[str, str],
    say: Callable[[str], None],
    in_use: Callable[[int], bool] = port_in_use,
) -> tuple[int, list[str]] | int:
    """Everything before LiteLLM starts. Returns (port, proxy arguments), or
    the exit code when the gateway must not start."""
    try:
        settings = load_settings(paths)
    except GatewayConfigError as error:
        say(f"gateway: {error}")
        return EXIT_NOT_READY
    if not settings.configured:
        say("gateway: the upstream address is not configured; set it in OEP Settings")
        return EXIT_NOT_READY
    chosen = port or settings.port
    try:
        text = read_launch_config(paths, settings)
    except FileNotFoundError:
        say("gateway: no configuration; set the upstream in OEP Settings")
        return EXIT_NOT_READY
    problems = validate_config_text(text, settings.allow_lan)
    if problems:
        say("gateway: the configuration is not usable: " + "; ".join(problems))
        return EXIT_NOT_READY
    missing = secrets_file.load_into(environ, settings.secrets_path(paths), allow_lan=settings.allow_lan)
    if missing:
        say("gateway: missing " + ", ".join(missing) + " in the token file; refresh the token in OEP Settings")
        return EXIT_NOT_READY
    info = secrets_file.token_info(environ.get(TOKEN_VARIABLE))
    if info.expired():
        say("gateway: the upstream token has expired; refresh it in OEP Settings")
        return EXIT_NOT_READY
    if in_use(chosen):
        say(f"gateway: port {chosen} is already served; not starting a second one")
        return EXIT_ALREADY_SERVED
    offline_environment(environ)
    host = ALL_ADDRESSES if settings.allow_lan else LOOPBACK
    return chosen, ["--config", str(paths.config), "--port", str(chosen), "--host", host]


def lan_auth(app, key: str):
    """Protect the LAN listener while letting this computer use it directly."""
    expected = key.encode("utf-8")
    authorization = (b"authorization", b"Bearer " + expected)
    bearer_headers = {b"authorization", b"x-litellm-api-key"}
    api_key_headers = {b"x-litellm-api-key", b"api-key", b"x-api-key", b"x-goog-api-key", b"ocp-apim-subscription-key"}
    credential_headers = bearer_headers | api_key_headers

    def matches(name: bytes, value: bytes) -> bool:
        if name in bearer_headers:
            scheme, separator, token = value.partition(b" ")
            if separator and scheme.lower() == b"bearer":
                return compare_digest(token, expected)
        return name in api_key_headers and compare_digest(value, expected)

    async def handle(scope, receive, send):
        if scope["type"] != "http" or scope["path"] == "/health/liveliness":
            await app(scope, receive, send)
            return
        headers = scope["headers"]
        loopback = (scope.get("client") or (None,))[0] == LOOPBACK
        if not loopback and not any(matches(name, value) for name, value in headers):
            # LiteLLM's exception handler can require a database package this proxy does not ship.
            await send({"type": "http.response.start", "status": 401,
                        "headers": [(b"content-type", b"application/json"), (b"www-authenticate", b"Bearer")]})
            await send({"type": "http.response.body", "body": b'{"error":{"message":"Gateway key required or invalid"}}'})
            return
        headers = [(name, value) for name, value in headers if name not in credential_headers]
        await app({**scope, "headers": [*headers, authorization]}, receive, send)

    return handle


def configure_proxy(proxy_cli, key: str) -> None:
    if not key:
        # LiteLLM warns about this deliberate loopback-only configuration.
        from litellm._logging import verbose_proxy_logger

        verbose_proxy_logger.addFilter(
            lambda record: not record.getMessage().startswith("LITELLM_MASTER_KEY is not set!")
        )
        return

    # The pinned LiteLLM CLI uses this helper when it starts its single Uvicorn
    # worker. Disable forwarded addresses before making any peer-based decision.
    helpers = proxy_cli.ProxyInitializationHelpers
    default_args = helpers._get_default_unvicorn_init_args

    def uvicorn_args(*args, **kwargs):
        from litellm.proxy.proxy_server import app

        return {**default_args(*args, **kwargs), "app": lan_auth(app, key), "proxy_headers": False}

    helpers._get_default_unvicorn_init_args = staticmethod(uvicorn_args)


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="oep_gateway launch")
    parser.add_argument("--home", default=None, help="the gateway home folder")
    parser.add_argument("--port", type=int, default=None)
    parser.add_argument(
        "--refresh-if-due",
        action="store_true",
        help="renew the upstream token first when it is close to expiry (autostart)",
    )
    args = parser.parse_args(argv)
    paths = GatewayPaths(default_home() if args.home is None else Path(args.home))

    def say(message: str) -> None:
        print(message, file=sys.stderr, flush=True)

    if args.refresh_if_due:
        try:
            result = token_refresh.refresh(paths, load_settings(paths))
        except (GatewayConfigError, OSError):
            say("gateway: token refresh skipped")
        else:
            say(f"gateway: token refresh: {result.code}")
    prepared = prepare(paths, args.port, os.environ, say)
    if isinstance(prepared, int):
        return prepared
    port, proxy_arguments = prepared
    version = litellm_version()
    if version is None:
        say("gateway: LiteLLM is not installed in this Python environment")
        return EXIT_NOT_READY
    if version != PINNED_LITELLM_VERSION:
        say(
            f"gateway: LiteLLM {version} is not the verified {PINNED_LITELLM_VERSION}; "
            "the streaming patch checks its target below"
        )
    try:
        patch.apply()
    except patch.GatewayPatchError as error:
        say(f"gateway: {error}")
        return EXIT_PATCH
    proxy_cli = importlib.import_module("litellm.proxy.proxy_cli")
    key = os.environ.get(MASTER_KEY_VARIABLE, "") if proxy_arguments[-1] == ALL_ADDRESSES else ""
    configure_proxy(proxy_cli, key)
    state.update(paths.state, pid=os.getpid(), started_at=state.now_text(), port=port, auth_mode="lan" if key else "local")
    say(f"gateway: LiteLLM {version} starting on port {port}")
    sys.argv = ["litellm", *proxy_arguments]
    proxy_cli.run_server()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
