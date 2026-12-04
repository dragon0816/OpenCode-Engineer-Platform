"""Obtain the gateway sign-in cookie over HTTPS with Windows SSPI.

The upstream's sign-in path usually redirects to an identity provider on a
sibling host, which answers with Negotiate and redirects back with the token
cookie. Redirects are followed one hop at a time, only over HTTPS and only to
hosts under the upstream's registrable parent domain (see `RedirectRule`).
Each host that offers Negotiate gets its own SSPI context, with that host's
SPN and a channel binding to that host's TLS certificate.
"""

from __future__ import annotations

import base64
import hashlib
import http.client
import ipaddress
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
EXIT_REDIRECT_BLOCKED = 16
EXIT_NO_NEGOTIATE = 17
#: Redirects followed after the first sign-in request.
MAX_REDIRECTS = 10
CHALLENGE = re.compile(r"(?:^|,)\s*Negotiate(?:[ \t]+([A-Za-z0-9+/]+={0,2}))?\s*(?=,|$)", re.I)

#: Why a redirect was refused. Only these words are reported, never the URL.
REFUSED_CLASSES = ("http", "scheme", "userinfo", "ip-literal", "outside-suffix", "invalid", "hop-limit")


def origin(url: str) -> tuple[str, int] | None:
    # Reject characters that the HTTP and URL parsers may interpret differently.
    if any(ord(char) <= 32 or char == "\\" for char in url):
        return None
    try:
        parts = urlsplit(url)
        if parts.scheme == "https" and parts.hostname and parts.username is None:
            port = parts.port if parts.port is not None else 443
            if port > 0:
                return parts.hostname.encode("idna").decode("ascii").lower(), port
    except (ValueError, UnicodeError):
        pass
    return None


def is_ip(host: str) -> bool:
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        return False


def canonical_name(host: str) -> str:
    """The Windows DNS canonical name of a single-label host; other names as given."""
    if "." not in host and ":" not in host:
        try:
            names = socket.getaddrinfo(host, None, flags=socket.AI_CANONNAME)
            canonical = next((name[3].rstrip(".") for name in names if "." in name[3].rstrip(".")), "")
            if canonical:
                return canonical.encode("idna").decode("ascii").lower()
        except (OSError, UnicodeError):
            pass
    return host


def target_spn(host: str) -> str:
    return "HTTP/" + canonical_name(host)


class RedirectRule:
    """Which redirect targets sign-in may follow with Windows credentials and cookies.

    Allowed: HTTPS without userinfo to the upstream host, or to a host whose
    name ends, on a label boundary, with the last two DNS labels of the
    upstream (its conservative registrable parent domain). IP literals are
    allowed only when the upstream itself is that IP and port.
    """

    def __init__(self, upstream: tuple[str, int], canonical=canonical_name):
        self.upstream = upstream
        self.canonical = canonical
        host = upstream[0]
        self.ip = is_ip(host)
        name = host if self.ip else canonical(host)
        self.suffix = "" if self.ip or "." not in name else ".".join(name.split(".")[-2:])

    def refused(self, url: str) -> str | None:
        """None when `url` may be followed, otherwise its class from REFUSED_CLASSES."""
        authority = origin(url)
        if authority is None:
            try:
                parts = urlsplit(url)
                scheme, user = parts.scheme.lower(), parts.username
            except ValueError:
                return "invalid"
            if any(ord(char) <= 32 or char == "\\" for char in url):
                return "invalid"
            if scheme == "http":
                return "http"
            if scheme != "https":
                return "scheme"
            return "userinfo" if user is not None else "invalid"
        host, _ = authority
        if authority == self.upstream or (host == self.upstream[0] and not self.ip):
            return None
        if is_ip(host):
            return "ip-literal"
        if not self.suffix:
            return "outside-suffix"
        name = self.canonical(host) if "." not in host else host
        if name == self.suffix or name.endswith("." + self.suffix):
            return None
        return "outside-suffix"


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


class _Outcome(Exception):
    def __init__(self, code: int, value: str = ""):
        super().__init__(code)
        self.code, self.value = code, value


def _exchange(url: str, authority: tuple[str, int], jar: CookieJar, sspi, connect, routes, bind,
              deadline: float) -> tuple[int, str | None, bool]:
    """GET `url` on one host, running Negotiate there when it answers 401.

    Returns the final status, its Location and whether SSPI ran on this host.
    """
    host, _ = authority
    connection = open_connection(authority, routes, connect, deadline)
    try:
        auth = None
        authorization = None
        for _ in range(5):
            timeout = min(15, deadline - time.monotonic())
            if timeout <= 0:
                raise _Outcome(EXIT_NO_COOKIE)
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
                        raise _Outcome(EXIT_REJECTED)
            challenge_data = base64.b64decode(challenge[1], validate=True) if challenge and challenge[1] else None
            if status != 401:
                if auth is not None and challenge_data:
                    # Mutual authentication: the final leg arrives with the success response.
                    auth.authorize(bind(peer, challenge_data))
                return status, location, auth is not None
            if auth is None and not challenge:
                return status, location, False
            if not challenge or not connection.sock or (auth is not None and not challenge_data):
                raise _Outcome(EXIT_REJECTED)
            if auth is None:
                auth = sspi.ClientAuth("Negotiate", targetspn=target_spn(host))
            _, buffers = auth.authorize(bind(peer, challenge_data))
            output = buffers[0].Buffer
            if not output:
                raise _Outcome(EXIT_REJECTED)
            authorization = "Negotiate " + base64.b64encode(output).decode("ascii")
        raise _Outcome(EXIT_REJECTED)
    finally:
        connection.close()


def get_token(service: str, sign_in_path: str, sspi, *, connect=http.client.HTTPSConnection,
              routes=system_routes, bind=channel_input, canonical=canonical_name) -> tuple[int, str]:
    """Run the sign-in flow and return (exit code, value).

    The value is the token on success, the refused class (one of
    REFUSED_CLASSES) on EXIT_REDIRECT_BLOCKED and empty otherwise.
    """
    if not service.lower().startswith("https://"):
        return EXIT_HTTPS_REQUIRED, ""
    upstream = origin(service)
    url = service + sign_in_path
    if not upstream or origin(url) != upstream:
        return EXIT_NO_COOKIE, ""
    rule = RedirectRule(upstream, canonical)
    jar = CookieJar()
    deadline = time.monotonic() + 70
    selected: dict[tuple[str, int], tuple] = {}
    negotiated = False
    try:
        for hop in range(MAX_REDIRECTS + 1):
            authority = origin(url)
            assert authority is not None
            if authority not in selected:
                selected[authority] = routes("https://%s:%d/" % authority)
            status, location, ran = _exchange(url, authority, jar, sspi, connect, selected[authority], bind, deadline)
            negotiated = negotiated or ran
            if status == 401:
                return (EXIT_REJECTED if negotiated else EXIT_NO_NEGOTIATE), ""
            # The token must be visible to the upstream: a host cookie or a domain cookie covering it.
            base = Request(service + "/")
            jar.add_cookie_header(base)
            for cookie in (base.get_header("Cookie") or "").split(";"):
                name, _, value = cookie.strip().partition("=")
                if name == "token" and value:
                    return 0, value
            if not 300 <= status < 400 or not location:
                break
            if hop == MAX_REDIRECTS:
                return EXIT_REDIRECT_BLOCKED, "hop-limit"
            following = urljoin(url, location)
            refused = rule.refused(following)
            if refused:
                return EXIT_REDIRECT_BLOCKED, refused
            url = following
    except _Outcome as outcome:
        return outcome.code, outcome.value
    except ssl.SSLError:
        return EXIT_TLS, ""
    except ProxyUnavailable:
        return EXIT_PROXY, ""
    except (ImportError, ValueError, sspi.error):
        return EXIT_REJECTED, ""
    except (OSError, http.client.HTTPException):
        return EXIT_NO_COOKIE, ""
    return (EXIT_NO_COOKIE if negotiated else EXIT_NO_NEGOTIATE), ""
