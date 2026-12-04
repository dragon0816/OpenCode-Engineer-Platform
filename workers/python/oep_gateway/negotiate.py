"""Obtain the gateway sign-in cookie over HTTPS with Windows SSPI."""

from __future__ import annotations

import base64
import http.client
import re
import time
from http.cookiejar import CookieJar
from urllib.parse import urljoin, urlsplit, urlunsplit
from urllib.request import Request

EXIT_REJECTED = 11
EXIT_NO_COOKIE = 12
CHALLENGE = re.compile(r"(?:^|,)\s*Negotiate(?:[ \t]+([A-Za-z0-9+/]+={0,2}))?\s*(?=,|$)", re.I)


def origin(url: str) -> tuple[str, int] | None:
    # Reject characters that the HTTP and URL parsers may interpret differently.
    if any(ord(char) <= 32 or char == "\\" for char in url):
        return None
    try:
        parts = urlsplit(url)
        if parts.scheme == "https" and parts.hostname and parts.username is None:
            return parts.hostname.encode("idna").decode("ascii"), parts.port or 443
    except (ValueError, UnicodeError):
        pass
    return None


def get_token(service: str, sign_in_path: str, sspi, *, connect=http.client.HTTPSConnection) -> tuple[int, str]:
    authority = origin(service)
    url = service + sign_in_path
    if not authority or origin(url) != authority:
        return EXIT_NO_COOKIE, ""
    host, port = authority
    jar = CookieJar()
    deadline = time.monotonic() + 90
    connection = connect(host, port, timeout=15)
    try:
        for _ in range(10):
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
                with connection.getresponse() as response:
                    jar.extract_cookies(response, request)
                    status = response.status
                    location = response.getheader("Location")
                    challenge = CHALLENGE.search(response.getheader("WWW-Authenticate", ""))
                    if status == 401:
                        # Reuse the connection for connection-bound Negotiate packages.
                        if len(response.read(65537)) > 65536:
                            return EXIT_REJECTED, ""
                    else:
                        connection.close()
                if status != 401:
                    if auth is not None and challenge and challenge[1]:
                        auth.authorize(base64.b64decode(challenge[1], validate=True))
                    break
                if not challenge or (auth is not None and not challenge[1]):
                    return EXIT_REJECTED, ""
                if auth is None:
                    auth = sspi.ClientAuth("Negotiate", targetspn="HTTP/" + host)
                _, buffers = auth.authorize(base64.b64decode(challenge[1], validate=True) if challenge[1] else None)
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
    except (ValueError, sspi.error):
        return EXIT_REJECTED, ""
    except (OSError, http.client.HTTPException):
        return EXIT_NO_COOKIE, ""
    finally:
        connection.close()
    return EXIT_NO_COOKIE, ""
