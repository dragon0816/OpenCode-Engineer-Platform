"""Where the gateway keeps its files, and the LiteLLM configuration it runs.

Ported from AEP src/llm_gateway/config.py at 861d0c0. Differences: the home is
`%LOCALAPPDATA%\\oep-gateway` (or `OEP_GATEWAY_HOME`), there is NO default
upstream address or model list, and `allow_lan` selects the listen address.
Setup can import an existing gateway's local settings.

Nothing secret is ever written by `render_config`: the upstream token and the
local key are referenced as `os.environ/<NAME>` and the launcher loads them
from the token file into its own process only.

Layout under the gateway home, all inside the Windows user's profile and none
of it in the repository or the release:

    gateway.json          settings: port, upstream, models, allow_lan
    litellm-config.yaml   rendered from gateway.json
    gateway.env           upstream token and local key (NAME=value lines)
    state.json            pid, last token refresh, last test (no values)
    handoff.json          where OEP setup finds the address and key file
    logs/gateway.log      the gateway's own output
    runtime/              the gateway's own Python environment
"""

from __future__ import annotations

import json
import os
import re
import sys
import time
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path

from oep_gateway import DEFAULT_PORT

HOME_VARIABLE = "OEP_GATEWAY_HOME"
SETTINGS_FILE = "gateway.json"
CONFIG_FILE = "litellm-config.yaml"
SECRETS_FILE = "gateway.env"
STATE_FILE = "state.json"
HANDOFF_FILE = "handoff.json"
TOKEN_VARIABLE = "OEP_GATEWAY_UPSTREAM_TOKEN"
MASTER_KEY_VARIABLE = "LITELLM_MASTER_KEY"
LAN_MASTER_KEY = f"os.environ/{MASTER_KEY_VARIABLE}"
#: The Open WebUI style sign-in route the token refresh starts from.
DEFAULT_SIGN_IN_PATH = "/oauth/oidc/login"

_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
_PATH = re.compile(r"^/[A-Za-z0-9._~/-]{0,255}$")
_MASTER_KEY_SETTING = re.compile(r"(?m)^([ \t]*master_key:)[ \t]*(.*)$")


@dataclass(frozen=True)
class GatewayModel:
    """One name clients ask for, and the upstream model that answers it."""

    name: str
    upstream: str
    note: str = ""


class GatewayConfigError(ValueError):
    """The settings or the rendered configuration are not usable."""

    def __init__(self, message: str, *, field: str = "", line: int | None = None,
                 column: int | None = None) -> None:
        super().__init__(message)
        self.field = field
        self.line = line
        self.column = column


def default_home(environ: Mapping[str, str] | None = None) -> Path:
    env = os.environ if environ is None else environ
    explicit = env.get(HOME_VARIABLE, "").strip()
    if explicit:
        return Path(explicit)
    if sys.platform == "win32" and env.get("LOCALAPPDATA"):
        return Path(env["LOCALAPPDATA"]) / "oep-gateway"
    return Path.home() / ".oep-gateway"


@dataclass(frozen=True)
class GatewayPaths:
    home: Path

    @property
    def settings(self) -> Path:
        return self.home / SETTINGS_FILE

    @property
    def config(self) -> Path:
        return self.home / CONFIG_FILE

    @property
    def secrets(self) -> Path:
        return self.home / SECRETS_FILE

    @property
    def state(self) -> Path:
        return self.home / STATE_FILE

    @property
    def handoff(self) -> Path:
        return self.home / HANDOFF_FILE

    @property
    def logs(self) -> Path:
        return self.home / "logs"

    @property
    def log(self) -> Path:
        return self.logs / "gateway.log"

    @property
    def runtime(self) -> Path:
        return self.home / "runtime"


def check_upstream(upstream: str) -> None:
    """An upstream address is https (plain http only to this computer, for a
    test double), has no user name, query or fragment, and is one line."""
    if not upstream:
        return
    if len(upstream) > 2048 or any(c in upstream for c in " \"'\n\r\t#?\\"):
        raise GatewayConfigError("the upstream address contains unexpected characters")
    if not upstream.startswith(("https://", "http://127.0.0.1:", "http://localhost:")):
        raise GatewayConfigError("the upstream must be an https:// address")
    host = upstream.split("://", 1)[1].split("/", 1)[0]
    if not host or "@" in host:
        raise GatewayConfigError("the upstream address must not contain a user name or password")


@dataclass(frozen=True)
class GatewaySettings:
    port: int = DEFAULT_PORT
    #: The upstream chat service supplied by setup or Settings.
    upstream: str = ""
    default_model: str = ""
    models: tuple[GatewayModel, ...] = field(default=())
    #: A token file somewhere else to read instead of `gateway.env`.
    secrets_file: str = ""
    #: The Python of the gateway's own environment (where LiteLLM is).
    python: str = ""
    #: False: a gateway run outside OEP. OEP then only shows its status and
    #: tests it; it never starts, stops, refreshes or autostarts it.
    managed: bool = True
    #: True: listen on all addresses so other computers on the local network
    #: can use this gateway (with the key). Only set after the firewall rule
    #: for the Domain and Private profiles was added.
    allow_lan: bool = False
    sign_in_path: str = DEFAULT_SIGN_IN_PATH

    def __post_init__(self) -> None:
        if not 1024 <= self.port <= 65535:
            raise GatewayConfigError("the gateway port must be between 1024 and 65535")
        check_upstream(self.upstream)
        if not _PATH.match(self.sign_in_path):
            raise GatewayConfigError("the sign-in path must start with / and be a plain path")
        names = [model.name for model in self.models]
        if len(names) != len(set(names)):
            raise GatewayConfigError("each model name may appear once", field="models")
        for model in self.models:
            if not _NAME.match(model.name) or not _NAME.match(model.upstream):
                raise GatewayConfigError("a model name is invalid", field="models")
        if self.default_model and self.default_model not in names:
            raise GatewayConfigError("the default model must be one of the models", field="models")

    @property
    def configured(self) -> bool:
        """Whether the gateway knows where to send requests."""
        return bool(self.upstream and self.models)

    @property
    def auth_mode(self) -> str:
        return "lan" if self.allow_lan else "local"

    def problems(self) -> list[str]:
        problems = []
        if not self.upstream:
            problems.append("no_upstream")
        if not self.models:
            problems.append("no_models")
        return problems

    def to_json(self) -> dict[str, object]:
        return {
            "port": self.port,
            "upstream": self.upstream,
            "default_model": self.default_model,
            "secrets_file": self.secrets_file,
            "python": self.python,
            "managed": self.managed,
            "allow_lan": self.allow_lan,
            "sign_in_path": self.sign_in_path,
            "models": [
                {"name": m.name, "upstream": m.upstream, "note": m.note} for m in self.models
            ],
        }

    @classmethod
    def from_json(cls, data: Mapping[str, object]) -> GatewaySettings:
        raw_models = data.get("models", [])
        if not isinstance(raw_models, Sequence) or isinstance(raw_models, str):
            raise GatewayConfigError("models must be a list", field="models")
        parsed = []
        for item in raw_models:
            if isinstance(item, str):
                parsed.append(GatewayModel(item, item))
                continue
            if not isinstance(item, Mapping):
                raise GatewayConfigError("each model must be a name or an object with name and upstream", field="models")
            name, upstream = item.get("name"), item.get("upstream", item.get("name"))
            note = item.get("note", "")
            if not isinstance(name, str) or not isinstance(upstream, str):
                raise GatewayConfigError("each model needs a name and an upstream", field="models")
            parsed.append(GatewayModel(name, upstream, note if isinstance(note, str) else ""))
        port = data.get("port", DEFAULT_PORT)
        upstream = data.get("upstream", "")
        default_model = data.get("default_model", "")
        secrets_file = data.get("secrets_file", "")
        python = data.get("python", "")
        sign_in_path = data.get("sign_in_path", DEFAULT_SIGN_IN_PATH)
        flags = {name: data.get(name, default) for name, default in (("managed", True), ("allow_lan", False))}
        if any(not isinstance(value, bool) for value in flags.values()):
            raise GatewayConfigError("managed and allow_lan must be true or false")
        if not isinstance(port, int) or isinstance(port, bool):
            raise GatewayConfigError("port must be a number")
        texts = (upstream, default_model, secrets_file, python, sign_in_path)
        if not all(isinstance(value, str) for value in texts):
            raise GatewayConfigError("upstream, default_model, secrets_file and python must be text")
        models = tuple(parsed)
        return cls(
            port=port,
            upstream=str(upstream),
            default_model=str(default_model) or (models[0].name if models else ""),
            models=models,
            secrets_file=str(secrets_file),
            python=str(python),
            managed=bool(flags["managed"]),
            allow_lan=bool(flags["allow_lan"]),
            sign_in_path=str(sign_in_path),
        )

    def secrets_path(self, paths: GatewayPaths) -> Path:
        return Path(self.secrets_file) if self.secrets_file else paths.secrets


def read_settings_object(paths: GatewayPaths) -> Mapping[str, object]:
    try:
        text = paths.settings.read_text(encoding="utf-8-sig")
    except FileNotFoundError:
        return {}
    except (UnicodeError, OSError) as error:
        raise GatewayConfigError(f"{SETTINGS_FILE} could not be read as UTF-8") from error
    try:
        data = json.loads(text)
    except json.JSONDecodeError as error:
        raise GatewayConfigError(f"{SETTINGS_FILE} is not valid JSON (line {error.lineno}, column {error.colno})",
                                 line=error.lineno, column=error.colno) from error
    if not isinstance(data, dict):
        raise GatewayConfigError(f"{SETTINGS_FILE} must hold an object")
    return data


def load_settings(paths: GatewayPaths) -> GatewaySettings:
    """The settings in the gateway home, or the empty defaults when there are none."""
    return GatewaySettings.from_json(read_settings_object(paths))


def repairable_settings(paths: GatewayPaths) -> tuple[GatewaySettings, bool]:
    """Keep independently valid settings when an explicit write repairs the file."""
    try:
        data = read_settings_object(paths)
    except GatewayConfigError:
        return GatewaySettings(), True
    try:
        return GatewaySettings.from_json(data), False
    except GatewayConfigError:
        accepted: dict[str, object] = {}
        for name in GatewaySettings().to_json():
            if name not in data or name == "default_model":
                continue
            candidate = {**accepted, name: data[name]}
            try:
                GatewaySettings.from_json(candidate)
            except GatewayConfigError:
                continue
            accepted = candidate
        if "default_model" in data:
            try:
                return GatewaySettings.from_json({**accepted, "default_model": data["default_model"]}), True
            except GatewayConfigError:
                pass
        return GatewaySettings.from_json(accepted), True


def save_settings(paths: GatewayPaths, settings: GatewaySettings) -> None:
    write_atomically(paths.settings, json.dumps(settings.to_json(), indent=2) + "\n")


#: How often a replace is tried when Windows refuses it for a moment (a scanner
#: or indexer holding the file), with a growing pause in between.
REPLACE_ATTEMPTS = 6


def write_atomically(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(text, encoding="utf-8", newline="\n")
    for attempt in range(REPLACE_ATTEMPTS):
        try:
            os.replace(temporary, path)
            return
        except PermissionError:
            if attempt == REPLACE_ATTEMPTS - 1:
                raise
            time.sleep(0.05 * (attempt + 1))


def render_config(settings: GatewaySettings) -> str:
    """The LiteLLM proxy configuration, with secrets only as references."""
    if not settings.configured:
        raise GatewayConfigError("the upstream address and models are not configured yet")
    lines = [
        "# Written by OEP from gateway.json. OEP renders it again when the",
        "# upstream or the models change in Settings.",
        "#",
        "# Provider prefix is hosted_vllm/, NOT openai/: for openai/ LiteLLM routes",
        "# gpt-5.4+ requests carrying tools and reasoning_effort to the Responses",
        "# API, which an Open WebUI style service does not have (405).",
        "# Secrets are never in this file: the launcher loads them from the token",
        "# file into its own process.",
        "",
        "model_list:",
    ]
    for model in settings.models:
        if model.note:
            lines.append(f"  # {model.note}")
        lines += [
            f"  - model_name: {model.name}",
            "    litellm_params:",
            f"      model: hosted_vllm/{model.upstream}",
            f"      api_base: {settings.upstream}",
            f"      api_key: os.environ/{TOKEN_VARIABLE}",
            "",
        ]
    lines += [
        "general_settings:",
        f"  master_key: {LAN_MASTER_KEY if settings.allow_lan else 'null'}",
        "",
        "litellm_settings:",
        "  # Required: makes /v1/messages (Anthropic format) use chat/completions upstream.",
        "  use_chat_completions_url_for_anthropic_messages: true",
        "  # The upstream may return non-standard usage fields.",
        "  drop_params: true",
        "  suppress_debug_info: true",
        "",
    ]
    return "\n".join(lines)


#: Text that looks like a credential value rather than a reference to one.
_SECRET_VALUES = (
    re.compile(r"eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}"),  # a JWT
    re.compile(r"(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{8,}"),  # an API / master key
)
#: A YAML credential setting given a literal instead of `os.environ/<NAME>`.
_SECRET_SETTING = re.compile(
    r"(?i)^\s*(api_key|master_key|token|password|secret)\s*:\s*(?!os\.environ/)\S+"
)


def find_secret_values(text: str) -> list[str]:
    """The lines of any text holding something shaped like a token or key."""
    return [
        f"line {number}"
        for number, line in enumerate(text.splitlines(), start=1)
        if any(pattern.search(line) for pattern in _SECRET_VALUES)
    ]


def find_secrets(text: str) -> list[str]:
    """The lines of a gateway configuration that hold a credential."""
    return [
        f"line {number}"
        for number, line in enumerate(text.splitlines(), start=1)
        if (_SECRET_SETTING.search(line) and line.strip() != "master_key: null")
        or any(p.search(line) for p in _SECRET_VALUES)
    ]


def validate_config_text(text: str, allow_lan: bool = False) -> list[str]:
    """Problems with a configuration file; empty when it is usable.

    Checked without a YAML parser, which OEP's own Python does not carry: the
    markers the gateway depends on, and that no secret is in it.
    """
    problems = [f"looks like a credential value at {where}" for where in find_secrets(text)]
    if not re.search(r"(?m)^model_list:\s*$", text):
        problems.append("no model_list")
    if not re.search(r"(?m)^\s*-\s*model_name:\s*\S+", text):
        problems.append("no model in model_list")
    expected = LAN_MASTER_KEY if allow_lan else "null"
    if [value for _, value in _MASTER_KEY_SETTING.findall(text)] != [expected]:
        problems.append(f"master_key must be {expected}")
    if "use_chat_completions_url_for_anthropic_messages: true" not in text:
        problems.append("use_chat_completions_url_for_anthropic_messages must be true")
    if re.search(r"(?m)^\s*model:\s*openai/", text):
        problems.append("a model uses openai/ (405 on the upstream); use hosted_vllm/")
    return problems


def derived_config_stale(paths: GatewayPaths, settings: GatewaySettings, expected: str | None = None) -> bool:
    if not settings.managed or not settings.configured:
        return False
    try:
        return (paths.config.stat().st_mtime_ns < paths.settings.stat().st_mtime_ns or
                paths.config.read_text(encoding="utf-8") != (expected if expected is not None else render_config(settings)))
    except (OSError, UnicodeError):
        return True


def read_launch_config(paths: GatewayPaths, settings: GatewaySettings) -> str:
    if settings.managed:
        expected = render_config(settings)
        if derived_config_stale(paths, settings, expected):
            write_atomically(paths.config, expected)
            write_handoff(paths, settings)
        return expected
    return paths.config.read_text(encoding="utf-8")


def write_handoff(paths: GatewayPaths, settings: GatewaySettings, version: str | None = None) -> None:
    """The handoff file OEP setup reads (DECISIONS "Local LLM gateway handoff
    contract"): where the gateway listens and which file holds its key. No
    secret values."""
    try:
        previous = json.loads(paths.handoff.read_text(encoding="utf-8-sig"))
    except (FileNotFoundError, UnicodeError, ValueError):
        previous = None
    previous_version = previous.get("version") if isinstance(previous, dict) else None
    if isinstance(previous, dict) and previous.get("formatVersion") == 1:
        directory = previous.get("installDir")
        if (isinstance(directory, str) and os.path.isabs(directory)
                and os.path.normcase(os.path.abspath(directory)) != os.path.normcase(os.path.abspath(paths.home))
                and all(isinstance(previous.get(field), str) and previous[field]
                        for field in ("baseUrl", "healthUrl", "version"))
                and (("keyFile" not in previous and "keyName" not in previous)
                     or all(isinstance(previous.get(field), str) and previous[field] for field in ("keyFile", "keyName")))):
            return  # The launcher can still discover the built-in gateway directly from gateway.json.
    base = f"http://127.0.0.1:{settings.port}"
    data = {
        "formatVersion": 1,
        "baseUrl": base,
        "healthUrl": f"{base}/health/liveliness",
        "installDir": str(paths.home.resolve()),
        "version": version or (previous_version if isinstance(previous_version, str) else "") or "0.0.0",
    }
    if settings.allow_lan:
        data.update(keyFile=str(settings.secrets_path(paths).resolve()), keyName=MASTER_KEY_VARIABLE)
    if settings.default_model:
        data["defaultModel"] = settings.default_model
    write_atomically(paths.handoff, json.dumps(data, indent=2) + "\n")


def init_home(
    paths: GatewayPaths, settings: GatewaySettings | None = None, *, force: bool = False, render: bool = True
) -> list[Path]:
    """Write gateway.json and litellm-config.yaml.

    Existing settings are the person's and are kept unless `settings` is given
    (from oep-gateway.json or Settings). The configuration is rendered again
    when it is missing, when `force` is set or when new settings were given,
    and only once the upstream is configured. Returns the files written.
    """
    written: list[Path] = []
    if settings is not None or not paths.settings.exists():
        save_settings(paths, settings or GatewaySettings())
        written.append(paths.settings)
    current = load_settings(paths)
    if render and current.configured and (force or settings is not None or not paths.config.exists()):
        write_atomically(paths.config, render_config(current))
        written.append(paths.config)
    paths.logs.mkdir(parents=True, exist_ok=True)
    return written


__all__ = [
    "GatewayConfigError",
    "GatewayModel",
    "GatewayPaths",
    "GatewaySettings",
    "check_upstream",
    "default_home",
    "find_secret_values",
    "find_secrets",
    "init_home",
    "load_settings",
    "render_config",
    "save_settings",
    "validate_config_text",
    "write_handoff",
]
