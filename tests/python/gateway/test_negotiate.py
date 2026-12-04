from __future__ import annotations

import http.client
import hashlib
import ssl
import subprocess
import struct
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from gateway.support import HomeCase, fake_jwt, settings
from oep_gateway import negotiate, secrets_file, system_proxy, token_refresh
from oep_gateway.config import TOKEN_VARIABLE


class FakeSSPI:
    class error(Exception):
        pass

    def __init__(self):
        self.calls = []

    def ClientAuth(self, package, *, targetspn):
        self.calls.append((package, targetspn))
        return self

    def authorize(self, challenge):
        self.calls.append(challenge)
        output = {None: b"first", b"server": b"second", b"final": b""}[challenge]
        return 0, [SimpleNamespace(Buffer=output)]


class Negotiate(HomeCase):
    def setUp(self):
        super().setUp()
        self.requests = []
        self.token = fake_jwt(20 * 86400)
        self.sspi = FakeSSPI()
        self.redirect = "/oidc/start"
        self.bad_challenge = False
        owner = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_GET(self):
                auth = self.headers.get("Authorization")
                owner.requests.append((self.path, auth, self.headers.get("Cookie"), self.client_address[1]))
                status, headers = 404, {}
                if self.path == "/login":
                    status, headers = 302, {"Location": owner.redirect, "Set-Cookie": "flow=fixture; Path=/; Secure"}
                elif self.path == "/oidc/start":
                    if not auth:
                        status, headers = 401, {"WWW-Authenticate": "Basic, Negotiate"}
                    elif auth == "Negotiate Zmlyc3Q=":
                        status = 401
                        headers = {"WWW-Authenticate": "Negotiate c2VydmVy" if not owner.bad_challenge else "Negotiate !"}
                    elif auth == "Negotiate c2Vjb25k":
                        status, headers = 302, {"WWW-Authenticate": "Negotiate ZmluYWw=", "Location": "/finish",
                                                "Set-Cookie": "token=ignored; Path=/oidc; Secure"}
                elif self.path == "/finish":
                    status, headers = 200, {"Set-Cookie": "token=" + owner.token + "; Path=/; Secure; HttpOnly"}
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
        self.service = "https://127.0.0.1:" + str(server.server_port)

    def fetch(self, service, sign_in_path, sspi):
        # Use a local HTTP fixture for the transport. The production factory is HTTPSConnection.
        return original(service, sign_in_path, sspi, connect=http.client.HTTPConnection,
                        bind=lambda _peer, challenge: challenge)

    def test_refresh_follows_redirects_and_stores_only_the_root_token(self):
        with (patch.object(token_refresh, "load_sspi", return_value=self.sspi),
              patch.object(token_refresh, "check_ticket", return_value=0),
              patch.object(negotiate, "get_token", side_effect=self.fetch)):
            result = token_refresh.refresh(self.paths, settings(upstream=self.service, sign_in_path="/login"),
                                           platform="win32", runner=lambda *_: self.fail("PowerShell was started"))
        self.assertEqual(result.code, "renewed")
        self.assertEqual(secrets_file.read(self.paths.secrets)[TOKEN_VARIABLE], self.token)
        self.assertEqual(self.sspi.calls, [("Negotiate", "HTTP/127.0.0.1"), None, b"server", b"final"])
        self.assertEqual([row[0] for row in self.requests], ["/login", "/oidc/start", "/oidc/start", "/oidc/start", "/finish"])
        self.assertEqual(len({row[3] for row in self.requests[1:4]}), 1)
        self.assertEqual(self.requests[-1][1:3], (None, "flow=fixture"))

    def test_redirect_from_an_ip_upstream_cannot_change_scheme_host_port_or_add_credentials(self):
        for location, refused in (("http://127.0.0.1/login", "http"), ("//unrelated.invalid/login", "outside-suffix"),
                                  ("https://127.0.0.1:1/login", "ip-literal"),
                                  (self.service.replace("https://", "https://user@") + "/login", "userinfo")):
            with self.subTest(location=location):
                self.redirect = location
                self.requests.clear()
                self.assertEqual(self.fetch(self.service, "/login", self.sspi), (negotiate.EXIT_REDIRECT_BLOCKED, refused))
                self.assertEqual([row[0] for row in self.requests], ["/login"])
        self.assertEqual(self.sspi.calls, [])

    def test_invalid_challenge_is_rejected(self):
        self.bad_challenge = True
        self.assertEqual(self.fetch(self.service, "/login", self.sspi), (negotiate.EXIT_REJECTED, ""))

    def test_plain_http_and_tls_failures_have_different_codes(self):
        self.assertEqual(self.fetch(self.service.replace("https:", "http:"), "/login", self.sspi),
                         (negotiate.EXIT_HTTPS_REQUIRED, ""))
        result = token_refresh.refresh(self.paths, settings(upstream=self.service.replace("https:", "http:")),
                                       platform="win32", runner=lambda *_: self.fail("PowerShell was started"))
        self.assertEqual(result.code, "sign_in_https_required")

        class FailingTLS(http.client.HTTPSConnection):
            def connect(self):
                raise ssl.SSLCertVerificationError("synthetic certificate error")

        self.assertEqual(original(self.service, "/login", self.sspi, connect=FailingTLS),
                         (negotiate.EXIT_TLS, ""))

    def test_rejected_sspi_retries_the_shipped_file_once(self):
        self.bad_challenge = True
        calls = []

        def runner(args, timeout):
            calls.append((args, timeout))
            return subprocess.CompletedProcess(args, 0, "OEP-TOKEN:" + self.token, "")

        with (patch.object(token_refresh, "load_sspi", return_value=self.sspi),
              patch.object(token_refresh, "check_ticket", return_value=0),
              patch.object(negotiate, "get_token", side_effect=self.fetch)):
            result = token_refresh.refresh(self.paths, settings(upstream=self.service, sign_in_path="/login"),
                                           platform="win32", runner=runner)
        self.assertEqual(result.code, "renewed")
        self.assertEqual(len(calls), 1)
        self.assertIn("-File", calls[0][0])
        self.assertLess(calls[0][1], 60)

    def test_single_label_spn_uses_windows_canonical_name(self):
        with patch.object(negotiate.socket, "getaddrinfo", return_value=[(0, 0, 0, "gateway.example.invalid", ())]):
            self.assertEqual(negotiate.target_spn("gateway"), "HTTP/gateway.example.invalid")
            self.assertEqual(negotiate.target_spn("configured.example.invalid"), "HTTP/configured.example.invalid")

    def test_channel_binding_contains_the_peer_certificate_hash_at_the_declared_offset(self):
        cert = b"synthetic peer DER"
        for algorithm, expected in (("sha1", "sha256"), ("sha384", "sha384")):
            binding = negotiate.endpoint_binding(cert, algorithm)
            fields = struct.unpack("<8I", binding[:32])
            self.assertEqual(fields, (0, 0, 0, 0, 0, 0, len(binding) - 32, 32))
            self.assertEqual(binding[32:], b"tls-server-end-point:" + hashlib.new(expected, cert).digest())

    def test_channel_binding_is_passed_in_its_own_sspi_buffer(self):
        cert = b"synthetic peer DER"
        cryptography = SimpleNamespace(x509=SimpleNamespace(
            load_der_x509_certificate=lambda _: SimpleNamespace(signature_hash_algorithm=SimpleNamespace(name="sha256"))))
        buffers = SimpleNamespace(PySecBufferDescType=list, PySecBufferType=lambda size, kind: SimpleNamespace(kind=kind))
        peer = SimpleNamespace(getpeercert=lambda **options: cert if options["binary_form"] else None)
        with patch.dict(sys.modules, {"cryptography": cryptography,
                                     "cryptography.exceptions": SimpleNamespace(UnsupportedAlgorithm=ValueError),
                                     "win32security": buffers,
                                     "sspicon": SimpleNamespace(SECBUFFER_CHANNEL_BINDINGS=14, SECBUFFER_TOKEN=2)}):
            self.assertEqual([buffer.kind for buffer in negotiate.channel_input(peer, None)], [14])
            challenge, binding = negotiate.channel_input(peer, b"server token")
        self.assertEqual((challenge.kind, challenge.Buffer), (2, b"server token"))
        self.assertEqual((binding.kind, binding.Buffer), (14, negotiate.endpoint_binding(cert, "sha256")))

    def test_system_proxy_uses_winhttp_routes_and_tunnels_to_the_upstream(self):
        url = "https://upstream.example.invalid/"
        with patch.object(system_proxy.sys, "platform", "win32"), patch.object(system_proxy, "helper_reply", side_effect=[
            {"autoDetect": True, "proxy": "https=static.invalid:9999"},
            {"list": "PROXY proxy.invalid:8080; DIRECT", "bypass": "*.other.invalid"},
        ]) as reply:
            routes = system_proxy.system_routes(url)
        self.assertEqual(routes, (("proxy.invalid", 8080), None))
        self.assertEqual(reply.call_args.kwargs, {"op": "auto", "url": url, "pac": "", "detect": True})
        with patch.object(system_proxy.sys, "platform", "win32"), patch.object(
                system_proxy, "helper_reply", return_value={"proxy": "https=static.invalid:9999", "bypass": "*.example.invalid"}):
            self.assertEqual(system_proxy.system_routes(url), (None,))
        calls = []

        class Tunnel:
            def __init__(self, host, port, timeout):
                calls.append(("connect to", host, port))

            def set_tunnel(self, host, port):
                calls.append(("tunnel to", host, port))

            def connect(self):
                calls.append(("connected",))

        negotiate.open_connection(("upstream.example.invalid", 443), routes, Tunnel, float("inf"))
        self.assertEqual(calls, [("connect to", "proxy.invalid", 8080),
                                 ("tunnel to", "upstream.example.invalid", 443), ("connected",)])
        # Windows could not be asked, or said that a PAC script applies and then gave no answer: no route is made up.
        for replies in ([OSError("synthetic")], [{"read": False}], [{"autoDetect": True}, {"error": "winhttp-12180"}]):
            with patch.object(system_proxy.sys, "platform", "win32"), patch.object(
                    system_proxy, "helper_reply", side_effect=replies), self.assertRaises(system_proxy.ProxyUnavailable):
                system_proxy.system_routes(url)
        # Loopback never goes through a proxy, and Windows is not asked about it.
        with patch.object(system_proxy, "helper_reply") as reply:
            self.assertEqual(system_proxy.system_routes("https://localhost:4000/"), (None,))
        reply.assert_not_called()

    @unittest.skipUnless(sys.platform == "win32", "WinHTTP")
    def test_winhttp_is_read_in_process_without_a_helper_program(self):
        config = system_proxy.helper_reply(op="config")
        self.assertEqual(sorted(config), ["autoConfigUrl", "autoDetect", "bypass", "proxy", "read"])
        self.assertIsInstance(config["read"], bool)
        self.assertIsInstance(config["autoDetect"], bool)
        # Neither a PAC address nor detection: WinHTTP refuses the question (error 87), and that is reported as such.
        self.assertEqual(system_proxy.helper_reply(op="auto", url="https://upstream.example.invalid/", pac="", detect=False),
                         {"error": "winhttp-87"})
        with self.assertRaises(system_proxy.ProxyUnavailable):
            system_proxy.helper_reply(op="other")
        source = Path(system_proxy.__file__).read_text(encoding="utf-8")
        self.assertNotIn("subprocess", source)
        self.assertNotIn(".exe", source)

original = negotiate.get_token
