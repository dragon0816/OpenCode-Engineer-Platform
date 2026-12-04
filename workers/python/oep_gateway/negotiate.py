"""Obtain the gateway sign-in cookie over HTTPS with Windows SSPI."""

from __future__ import annotations

import base64
import hashlib
import http.client
import re
import socket
import ssl
import struct
import time
from http.cookiejar import CookieJar
from urllib.parse import urljoin, urlsplit, urlunsplit
from urllib.request import Request
from oep_gateway.system_proxy import ProxyUnavailable, system_routes

EXIT_REJECTED = 11
EXIT_NO_COOKIE = 12
EXIT_TLS = 13
EXIT_HTTPS_REQUIRED = 14
EXIT_PROXY = 15
CHALLENGE = re.compile(r"(?:^|,)\s*Negotiate(?:[ \t]+([A-Za-z0-9+/]+={0,2}))?\s*(?=,|$)", re.I)


def origin(url: str) -> tuple[str, int] | None:
    # Reject characters that the HTTP and URL parsers may interpret differently.
    if any(ord(char) <= 32 or char == "\\" for char in url):
        return None
    try:
        parts = urlsplit(url)
        if parts.scheme == "https" and parts.hostname and parts.username is None:
            port = parts.port if parts.port is not None else 443
            if port > 0:
                return parts.hostname.encode("idna").decode("ascii"), port
    except (ValueError, UnicodeError):
        pass
    return None


def target_spn(host: str) -> str:
    if "." not in host and ":" not in host:
        try:
            names = socket.getaddrinfo(host, None, flags=socket.AI_CANONNAME)
            canonical = next((name[3].rstrip(".") for name in names if "." in name[3].rstrip(".")), "")
            if canonical:
                host = canonical.encode("idna").decode("ascii").lower()
        except (OSError, UnicodeError):
            pass
    return "HTTP/" + host


def endpoint_binding(certificate: bytes, signature_hash: str) -> bytes:
    # RFC 5929 hashes the peer's DER certificate. Weak signature hashes use SHA-256.
    algorithm = "sha256" if signature_hash in {"md5", "sha1"} else signature_hash
    data = b"tls-server-end-point:" + hashlib.new(algorithm, certificate).digest()
    return struct.pack("<8I", 0, 0, 0, 0, 0, 0, len(data), 32) + data


def channel_input(peer, challenge: bytes | None):
    from cryptography import x509
    from cryptography.exceptions import UnsupportedAlgorithm
    import sspicon
    import win32security

    certificate = peer.getpeercert(binary_form=True)
    if not certificate:
        raise ssl.SSLError("Missing TLS peer certificate")
    try:
        algorithm = x509.load_der_x509_certificate(certificate).signature_hash_algorithm
    except UnsupportedAlgorithm as exc:
        raise ValueError("Unsupported channel binding") from exc
    if algorithm is None:
        raise ValueError("No certificate signature hash for channel binding")
    binding = endpoint_binding(certificate, algorithm.name)
    buffers = win32security.PySecBufferDescType()
    if challenge is not None:
        token = win32security.PySecBufferType(len(challenge), sspicon.SECBUFFER_TOKEN)
        token.Buffer = challenge
        buffers.append(token)
    channel = win32security.PySecBufferType(len(binding), sspicon.SECBUFFER_CHANNEL_BINDINGS)
    channel.Buffer = binding
    buffers.append(channel)
    return buffers


def open_connection(authority: tuple[str, int], routes, connect, deadline: float):
    for route in routes:
        timeout = min(15, deadline - time.monotonic())
        if timeout <= 0:
            break
        connection = connect(*(route or authority), timeout=timeout)
        if route:
            connection.set_tunnel(*authority)
        try:
            connection.connect()
            return connection
        except ssl.SSLError:
            connection.close()
            raise
        except (OSError, http.client.HTTPException):
            connection.close()
            if not route:
                raise
    raise ProxyUnavailable()


def get_token(service: str, sign_in_path: str, sspi, *, connect=http.client.HTTPSConnection,
              routes=system_routes, bind=channel_input) -> tuple[int, str]:
    if not service.lower().startswith("https://"):
        return EXIT_HTTPS_REQUIRED, ""
    authority = origin(service)
    url = service + sign_in_path
    if not authority or origin(url) != authority:
        return EXIT_NO_COOKIE, ""
    host, _ = authority
    jar = CookieJar()
    deadline = time.monotonic() + 70
    connection = None
    try:
        selected = routes(service + "/")
        for _ in range(10):
            connection = open_connection(authority, selected, connect, deadline)
            auth = None
            authorization = None
            for _ in range(5):
                timeout = min(15, deadline - time.monotonic())
                if timeout <= 0:
                    return EXIT_NO_COOKIE, ""
                connection.timeout = timeout
                if connection.sock:
                    connection.sock.settimeout(timeout)
                request = Request(url)
                jar.add_cookie_header(request)
                if authorization:
                    request.add_header("Authorization", authorization)
                parts = urlsplit(url)
                path = urlunsplit(("", "", parts.path or "/", parts.query, ""))
                connection.request("GET", path, headers=dict(request.header_items()))
                peer = connection.sock
                with connection.getresponse() as response:
                    jar.extract_cookies(response, request)
                    status = response.status
                    location = response.getheader("Location")
                    challenge = CHALLENGE.search(response.getheader("WWW-Authenticate", ""))
                    if status == 401:
                        # Reuse the connection for connection-bound Negotiate packages.
                        if len(response.read(65537)) > 65536:
                            return EXIT_REJECTED, ""
                challenge_data = base64.b64decode(challenge[1], validate=True) if challenge and challenge[1] else None
                if status != 401:
                    if auth is not None and challenge_data:
                        auth.authorize(bind(peer, challenge_data))
                    connection.close()
                    break
                if not challenge or not connection.sock or (auth is not None and not challenge_data):
                    return EXIT_REJECTED, ""
                if auth is None:
                    auth = sspi.ClientAuth("Negotiate", targetspn=target_spn(host))
                _, buffers = auth.authorize(bind(peer, challenge_data))
                output = buffers[0].Buffer
                if not output:
                    return EXIT_REJECTED, ""
                authorization = "Negotiate " + base64.b64encode(output).decode("ascii")
            else:
                return EXIT_REJECTED, ""

            base = Request(service + "/")
            jar.add_cookie_header(base)
            for cookie in (base.get_header("Cookie") or "").split(";"):
                name, _, value = cookie.strip().partition("=")
                if name == "token" and value:
                    return 0, value
            if not 300 <= status < 400 or not location:
                break
            url = urljoin(url, location)
            if origin(url) != authority:
                break
    except ssl.SSLError:
        return EXIT_TLS, ""
    except ProxyUnavailable:
        return EXIT_PROXY, ""
    except (ImportError, ValueError, sspi.error):
        return EXIT_REJECTED, ""
    except (OSError, http.client.HTTPException):
        return EXIT_NO_COOKIE, ""
    finally:
        if connection is not None:
            connection.close()
    return EXIT_NO_COOKIE, ""
