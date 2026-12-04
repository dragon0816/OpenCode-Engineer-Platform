from __future__ import annotations

import http.client
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
from unittest.mock import patch

from gateway.support import HomeCase, fake_jwt, settings
from oep_gateway import negotiate, secrets_file, token_refresh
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
        return negotiate.get_token(service, sign_in_path, sspi, connect=http.client.HTTPConnection)

    def test_refresh_follows_redirects_and_stores_only_the_root_token(self):
        with (patch.object(token_refresh, "load_sspi", return_value=self.sspi),
              patch.object(token_refresh, "check_ticket", return_value=0),
              patch.object(negotiate, "get_token", side_effect=lambda *args: original(*args, connect=http.client.HTTPConnection))):
            result = token_refresh.refresh(self.paths, settings(upstream=self.service, sign_in_path="/login"),
                                           platform="win32", runner=lambda *_: self.fail("PowerShell was started"))
        self.assertEqual(result.code, "renewed")
        self.assertEqual(secrets_file.read(self.paths.secrets)[TOKEN_VARIABLE], self.token)
        self.assertEqual(self.sspi.calls, [("Negotiate", "HTTP/127.0.0.1"), None, b"server", b"final"])
        self.assertEqual([row[0] for row in self.requests], ["/login", "/oidc/start", "/oidc/start", "/oidc/start", "/finish"])
        self.assertEqual(len({row[3] for row in self.requests[1:4]}), 1)
        self.assertEqual(self.requests[-1][1:3], (None, "flow=fixture"))

    def test_redirect_cannot_change_scheme_host_port_or_add_credentials(self):
        for location in ("http://127.0.0.1/login", "//unrelated.invalid/login", "https://127.0.0.1:1/login",
                         self.service.replace("https://", "https://user@") + "/login"):
            with self.subTest(location=location):
                self.redirect = location
                self.requests.clear()
                self.assertEqual(self.fetch(self.service, "/login", self.sspi), (negotiate.EXIT_NO_COOKIE, ""))
                self.assertEqual([row[0] for row in self.requests], ["/login"])
        self.assertEqual(self.sspi.calls, [])

    def test_invalid_challenge_is_rejected(self):
        self.bad_challenge = True
        self.assertEqual(self.fetch(self.service, "/login", self.sspi), (negotiate.EXIT_REJECTED, ""))


original = negotiate.get_token
