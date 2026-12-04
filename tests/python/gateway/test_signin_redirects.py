"""Windows sign-in across the upstream and its identity provider.

The fixture mirrors the field shape with synthetic names: the upstream
`svc.cloud.example.test` redirects its sign-in path to a Keycloak-style
identity provider `idp.cloud.example.test`, which answers Negotiate and
redirects back to the upstream, which sets the `token` cookie. Each synthetic
host is a local HTTP server; the URLs keep the https scheme and the transport
factory maps each host to its server (the production factory is
HTTPSConnection).
"""

from __future__ import annotations

import http.client
import os
import shutil
import subprocess
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
from unittest.mock import patch

from gateway.support import ROOT, HomeCase, fake_jwt, scratch, settings
from oep_gateway import negotiate, secrets_file, token_refresh
from oep_gateway.config import TOKEN_VARIABLE

UPSTREAM = "svc.cloud.example.test"
IDP = "idp.cloud.example.test"
OUTSIDE = "idp.elsewhere.invalid"
SIGN_IN = "/oauth/oidc/login"
AUTH = "/realms/r/protocol/openid-connect/auth"
SCRIPT = ROOT / "workers" / "python" / "oep_gateway" / "refresh-token.ps1"


class Context:
    def __init__(self, owner, spn):
        self.owner, self.spn = owner, spn

    def authorize(self, challenge):
        self.owner.calls.append((self.spn, challenge))
        output = {None: b"first", b"server": b"second", b"final": b""}[challenge]
        return 0, [SimpleNamespace(Buffer=output)]


class FakeSSPI:
    """One security context per ClientAuth call, recorded with its SPN."""

    class error(Exception):
        pass

    def __init__(self):
        self.spns = []
        self.calls = []

    def ClientAuth(self, package, *, targetspn):
        assert package == "Negotiate"
        self.spns.append(targetspn)
        return Context(self, targetspn)


def negotiate_leg(auth, done):
    """The three Negotiate legs a host runs: offer, continue, then `done` with the final token."""
    if not auth:
        return 401, {"WWW-Authenticate": "Negotiate"}
    if auth == "Negotiate Zmlyc3Q=":
        return 401, {"WWW-Authenticate": "Negotiate c2VydmVy"}
    if auth == "Negotiate c2Vjb25k":
        status, headers = done
        return status, {"WWW-Authenticate": "Negotiate ZmluYWw=", **headers}
    return 403, {}


class SignInRedirects(HomeCase):
    def setUp(self):
        super().setUp()
        self.token = fake_jwt(20 * 86400)
        self.sspi = FakeSSPI()
        self.requests: list[tuple[str, str, str | None, str | None]] = []
        self.bound: list[tuple[str, bytes | None]] = []
        self.routed: list[str] = []
        self.ports: dict[str, int] = {}
        self.hosts: dict[int, str] = {}
        self.routes = {}
        for host in (UPSTREAM, IDP, OUTSIDE):
            self.serve(host)
        back = f"https://{UPSTREAM}/oauth/oidc/callback?code=synthetic"
        self.routes = {
            (UPSTREAM, SIGN_IN): lambda auth, cookie: (302, {
                "Location": f"https://{IDP}{AUTH}?client_id=svc", "Set-Cookie": "flow=svc; Path=/; Secure"}),
            (IDP, AUTH): lambda auth, cookie: negotiate_leg(auth, (302, {
                "Location": back, "Set-Cookie": "KEYCLOAK_SESSION=synthetic; Path=/realms/r; Secure"})),
            (UPSTREAM, "/oauth/oidc/callback"): lambda auth, cookie: (200, {
                "Set-Cookie": "token=" + self.token + "; Path=/; Secure; HttpOnly"} if cookie == "flow=svc" else {}),
        }

    def serve(self, host):
        owner = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_GET(self):
                auth, cookie = self.headers.get("Authorization"), self.headers.get("Cookie")
                owner.requests.append((host, self.path, auth, cookie))
                path = self.path.split("?", 1)[0]
                route = owner.routes.get((host, path))
                status, headers = route(auth, cookie) if route else (404, {})
                self.send_response(status)
                for key, value in headers.items():
                    self.send_header(key, value)
                self.send_header("Content-Length", "0")
                self.end_headers()

            def log_message(self, *_args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        serving = threading.Thread(target=server.serve_forever, daemon=True)
        serving.start()
        self.addCleanup(server.server_close)
        self.addCleanup(serving.join, 5)
        self.addCleanup(server.shutdown)
        self.ports[host] = server.server_port
        self.hosts[server.server_port] = host

    def connect(self, host, port, timeout):
        assert port == 443, port
        return http.client.HTTPConnection("127.0.0.1", self.ports[host], timeout=timeout)

    def bind(self, peer, challenge):
        # The production binding hashes this peer's TLS certificate; record whose connection it came from.
        self.bound.append((self.hosts[peer.getpeername()[1]], challenge))
        return challenge

    def route(self, url):
        self.routed.append(url)
        return (None,)

    def fetch(self, service=f"https://{UPSTREAM}", sign_in_path=SIGN_IN, sspi=None):
        return original(service, sign_in_path, sspi or self.sspi, connect=self.connect, routes=self.route,
                        bind=self.bind)

    def refresh(self, runner=None):
        with (patch.object(token_refresh, "load_sspi", return_value=self.sspi),
              patch.object(token_refresh, "check_ticket", return_value=0),
              patch.object(negotiate, "get_token", side_effect=self.fetch)):
            return token_refresh.refresh(
                self.paths, settings(upstream=f"https://{UPSTREAM}/v1", sign_in_path=SIGN_IN), platform="win32",
                runner=runner or (lambda *_: self.fail("PowerShell was started")))

    def sent_to(self, host):
        return [row for row in self.requests if row[0] == host]

    def test_negotiate_runs_on_the_sibling_identity_provider_and_the_token_comes_back_to_the_upstream(self):
        result = self.refresh()
        self.assertEqual(result.code, "renewed")
        self.assertEqual(secrets_file.read(self.paths.secrets)[TOKEN_VARIABLE], self.token)
        self.assertEqual(self.sspi.spns, ["HTTP/" + IDP])
        self.assertEqual(self.sspi.calls, [("HTTP/" + IDP, None), ("HTTP/" + IDP, b"server"), ("HTTP/" + IDP, b"final")])
        self.assertEqual(self.bound, [(IDP, None), (IDP, b"server"), (IDP, b"final")])
        self.assertEqual([(row[0], row[1].split("?")[0]) for row in self.requests], [
            (UPSTREAM, SIGN_IN), (IDP, AUTH), (IDP, AUTH), (IDP, AUTH), (UPSTREAM, "/oauth/oidc/callback")])
        # Credentials only go to the host that asked; each host only gets its own cookies.
        self.assertTrue(all(row[2] is None for row in self.sent_to(UPSTREAM)))
        self.assertTrue(all(row[3] is None for row in self.sent_to(IDP)))
        self.assertEqual(self.sent_to(UPSTREAM)[-1][3], "flow=svc")
        self.assertEqual(self.routed, [f"https://{UPSTREAM}:443/", f"https://{IDP}:443/"])

    def test_spn_and_channel_binding_follow_each_host_that_offers_negotiate(self):
        self.routes[(UPSTREAM, SIGN_IN)] = lambda auth, cookie: negotiate_leg(auth, (302, {
            "Location": f"https://{IDP}{AUTH}", "Set-Cookie": "flow=svc; Path=/; Secure"}))
        self.assertEqual(self.fetch(), (0, self.token))
        self.assertEqual(self.sspi.spns, ["HTTP/" + UPSTREAM, "HTTP/" + IDP])
        self.assertEqual([spn for spn, _ in self.sspi.calls], ["HTTP/" + UPSTREAM] * 3 + ["HTTP/" + IDP] * 3)
        self.assertEqual([host for host, _ in self.bound], [UPSTREAM] * 3 + [IDP] * 3)

    def test_redirect_outside_the_suffix_is_blocked_before_credentials_or_cookies_are_sent(self):
        for origin, location in ((UPSTREAM, f"https://{OUTSIDE}{AUTH}"), (IDP, f"https://{OUTSIDE}/back")):
            with self.subTest(origin=origin):
                self.requests.clear()
                self.sspi = FakeSSPI()
                if origin == IDP:
                    self.routes[(IDP, AUTH)] = lambda auth, cookie: negotiate_leg(auth, (302, {
                        "Location": f"https://{OUTSIDE}/back", "Set-Cookie": "session=idp; Domain=example.test; Path=/; Secure"}))
                else:
                    self.routes[(UPSTREAM, SIGN_IN)] = lambda auth, cookie: (302, {
                        "Location": location, "Set-Cookie": "flow=svc; Domain=cloud.example.test; Path=/; Secure"})
                self.assertEqual(self.fetch(), (negotiate.EXIT_REDIRECT_BLOCKED, "outside-suffix"))
                self.assertEqual(self.sent_to(OUTSIDE), [])
                if origin == UPSTREAM:
                    self.assertEqual(self.sspi.calls, [])

    def test_refresh_reports_the_blocked_class_and_never_the_url(self):
        self.routes[(UPSTREAM, SIGN_IN)] = lambda auth, cookie: (302, {"Location": f"https://{OUTSIDE}{AUTH}"})
        result = self.refresh()
        self.assertEqual((result.code, result.detail), ("redirect_blocked", "outside-suffix"))
        self.assertNotIn(OUTSIDE, str(result.to_json()))
        self.assertNotIn("elsewhere", str(result.to_json()))

    def test_downgrade_userinfo_ip_and_look_alike_hosts_are_blocked(self):
        cases = (
            (f"http://{IDP}{AUTH}", "http"),
            (f"ftp://{IDP}/", "scheme"),
            (f"https://user@{IDP}{AUTH}", "userinfo"),
            ("https://127.0.0.1/", "ip-literal"),
            ("https://[::1]/", "ip-literal"),
            ("https://notexample.test/", "outside-suffix"),
            ("https://example.test.elsewhere.invalid/", "outside-suffix"),
            (f"https://{IDP}\\@elsewhere.invalid/", "invalid"),
        )
        for location, refused in cases:
            with self.subTest(location=location):
                self.requests.clear()
                self.routes[(UPSTREAM, SIGN_IN)] = lambda auth, cookie, location=location: (302, {"Location": location})
                self.assertEqual(self.fetch(), (negotiate.EXIT_REDIRECT_BLOCKED, refused))
                self.assertEqual([row[0] for row in self.requests], [UPSTREAM])
        self.assertEqual(self.sspi.calls, [])

    def test_parent_domain_and_other_ports_under_the_suffix_are_followed(self):
        rule = negotiate.RedirectRule((UPSTREAM, 443))
        self.assertEqual(rule.suffix, "example.test")
        for url in (f"https://{IDP}{AUTH}", f"https://{UPSTREAM}:8443/x", "https://example.test/",
                    "https://deep.sso.cloud.example.test/", f"https://{IDP.upper()}/"):
            with self.subTest(url=url):
                self.assertIsNone(rule.refused(url))

    def test_single_label_upstream_uses_its_canonical_name_for_the_suffix(self):
        names = {"svc": UPSTREAM, "idp": IDP, "other": "other.elsewhere.invalid"}
        rule = negotiate.RedirectRule(("svc", 443), canonical=lambda host: names.get(host, host))
        self.assertIsNone(rule.refused("https://idp/x"))
        self.assertIsNone(rule.refused(f"https://{IDP}/x"))
        self.assertEqual(rule.refused("https://other/x"), "outside-suffix")
        lonely = negotiate.RedirectRule(("svc", 443), canonical=lambda host: host)
        self.assertIsNone(lonely.refused("https://svc:8443/x"))
        self.assertEqual(lonely.refused("https://idp/x"), "outside-suffix")

    def test_redirect_chain_is_capped_at_ten_hops(self):
        self.routes[(UPSTREAM, SIGN_IN)] = lambda auth, cookie: (302, {"Location": f"https://{IDP}/loop"})
        self.routes[(IDP, "/loop")] = lambda auth, cookie: (302, {"Location": f"https://{IDP}/loop"})
        self.assertEqual(self.fetch(), (negotiate.EXIT_REDIRECT_BLOCKED, "hop-limit"))
        self.assertEqual(len(self.requests), negotiate.MAX_REDIRECTS + 1)

    def test_no_negotiate_offered_is_named(self):
        for challenge in ({"WWW-Authenticate": "Basic realm=\"r\""}, {}):
            with self.subTest(challenge=challenge):
                self.routes[(IDP, AUTH)] = lambda auth, cookie, challenge=challenge: (401, challenge)
                self.assertEqual(self.fetch(), (negotiate.EXIT_NO_NEGOTIATE, ""))
        self.routes[(IDP, AUTH)] = lambda auth, cookie: (200, {})
        self.assertEqual(self.fetch(), (negotiate.EXIT_NO_NEGOTIATE, ""))
        self.assertEqual(self.sspi.calls, [])

    def test_refresh_keeps_negotiate_not_offered_when_the_script_finds_no_token_either(self):
        self.routes[(IDP, AUTH)] = lambda auth, cookie: (401, {"WWW-Authenticate": "Basic"})
        calls = []

        def runner(args, timeout):
            calls.append(args)
            return subprocess.CompletedProcess(args, negotiate.EXIT_NO_COOKIE, "", "")

        result = self.refresh(runner)
        self.assertEqual(result.code, "negotiate_not_offered")
        self.assertEqual(len(calls), 1)

    def test_completed_negotiate_without_a_token_is_no_token_issued(self):
        self.routes[(UPSTREAM, "/oauth/oidc/callback")] = lambda auth, cookie: (200, {})
        self.assertEqual(self.fetch(), (negotiate.EXIT_NO_COOKIE, ""))
        self.assertEqual(self.refresh().code, "no_token_issued")

    def test_token_must_be_visible_to_the_upstream(self):
        # A host-only token on the identity provider does not count.
        self.routes[(IDP, AUTH)] = lambda auth, cookie: negotiate_leg(auth, (302, {
            "Location": f"https://{UPSTREAM}/oauth/oidc/callback", "Set-Cookie": "token=" + self.token + "; Path=/; Secure"}))
        self.routes[(UPSTREAM, "/oauth/oidc/callback")] = lambda auth, cookie: (200, {})
        self.assertEqual(self.fetch(), (negotiate.EXIT_NO_COOKIE, ""))
        # A domain cookie from the identity provider that covers the upstream does.
        self.sspi = FakeSSPI()
        self.routes[(IDP, AUTH)] = lambda auth, cookie: negotiate_leg(auth, (302, {
            "Location": f"https://{UPSTREAM}/oauth/oidc/callback",
            "Set-Cookie": "token=" + self.token + "; Domain=cloud.example.test; Path=/; Secure"}))
        self.assertEqual(self.fetch(), (0, self.token))

    def test_script_redirect_refusal_is_reported_with_its_class(self):
        def runner(args, timeout):
            return subprocess.CompletedProcess(args, negotiate.EXIT_REDIRECT_BLOCKED, "OEP-REFUSED:http\n", "")

        with patch.object(token_refresh, "load_sspi", side_effect=ImportError("synthetic")), \
                patch.object(token_refresh, "check_ticket", return_value=0):
            result = token_refresh.refresh(self.paths, settings(upstream=f"https://{UPSTREAM}/v1"), platform="win32",
                                           runner=runner)
        self.assertEqual((result.code, result.detail), ("redirect_blocked", "http"))


@unittest.skipUnless(sys.platform == "win32" and shutil.which("powershell.exe"), "Windows PowerShell rule")
class ScriptRedirectRule(unittest.TestCase):
    """The shipped compatibility script applies the same rule as negotiate.RedirectRule."""

    def test_script_rule_matches_the_python_rule(self):
        cases = [
            (f"https://{UPSTREAM}", f"https://{IDP}{AUTH}"),
            (f"https://{UPSTREAM}", f"https://{UPSTREAM}/oauth/oidc/callback"),
            (f"https://{UPSTREAM}", "/relative/path"),
            (f"https://{UPSTREAM}", "https://example.test/"),
            (f"https://{UPSTREAM}", f"http://{IDP}{AUTH}"),
            (f"https://{UPSTREAM}", f"ftp://{IDP}/"),
            (f"https://{UPSTREAM}", f"https://user@{IDP}/"),
            (f"https://{UPSTREAM}", "https://127.0.0.1/"),
            (f"https://{UPSTREAM}", f"https://{OUTSIDE}/"),
            (f"https://{UPSTREAM}", "https://notexample.test/"),
            (f"https://{UPSTREAM}", "https://example.test.elsewhere.invalid/"),
            ("https://127.0.0.1:8443", "https://127.0.0.1:8443/next"),
            ("https://127.0.0.1:8443", "https://127.0.0.1:9443/next"),
            ("https://127.0.0.1:8443", f"https://{IDP}/"),
        ]
        folder = scratch()
        harness = folder / "rule.ps1"
        lines = [
            "$ErrorActionPreference = 'Stop'",
            "$ast = [Management.Automation.Language.Parser]::ParseFile($env:OEP_RULE_SCRIPT, [ref]$null, [ref]$null)",
            "$ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] }, $false) |",
            "    ForEach-Object { . ([ScriptBlock]::Create($_.Extent.Text)) }",
            "foreach ($line in [IO.File]::ReadAllLines($env:OEP_RULE_CASES)) {",
            "    $base, $location = $line.Split(\"`t\")",
            "    $upstream = [Uri]$base",
            "    $result = Get-SignInRedirect $upstream (Get-RedirectSuffix $upstream) $upstream $location",
            "    if ($result.Uri) { [Console]::Out.WriteLine('allow') } else { [Console]::Out.WriteLine($result.Refused) }",
            "}",
        ]
        harness.write_text("\r\n".join(lines) + "\r\n", encoding="utf-8")
        (folder / "cases.txt").write_text("\n".join("\t".join(case) for case in cases) + "\n", encoding="utf-8")
        completed = subprocess.run(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", str(harness)],
            capture_output=True, text=True, timeout=60, check=False, stdin=subprocess.DEVNULL,
            env={**os.environ, "OEP_RULE_SCRIPT": str(SCRIPT), "OEP_RULE_CASES": str(folder / "cases.txt")})
        self.assertEqual(completed.returncode, 0, completed.stderr)
        expected = []
        for base, location in cases:
            upstream = negotiate.origin(base)
            refused = negotiate.RedirectRule(upstream).refused(negotiate.urljoin(base + "/", location))
            expected.append(refused or "allow")
        self.assertEqual(completed.stdout.split(), expected)
        self.assertEqual(expected[:4], ["allow"] * 4)
        shutil.rmtree(folder, ignore_errors=True)


original = negotiate.get_token
