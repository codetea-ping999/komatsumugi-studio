"""Reject requests whose Host header is not a name this API serves.

Starlette's ``TrustedHostMiddleware`` is not used because older releases
(the ones ``fastapi>=0.104`` still allows) split the Host header at the first
``:``, which turns a bracketed IPv6 host such as ``[::1]:8000`` into ``[`` and
rejects it. This module parses the header itself so loopback over IPv6 works
on every supported Starlette version.
"""

from __future__ import annotations

import ipaddress
from collections.abc import Iterable

from starlette.responses import PlainTextResponse
from starlette.types import ASGIApp, Receive, Scope, Send


REJECTION_MESSAGE = (
    "Invalid host header. To serve this name (for example a Tailscale name or a LAN "
    "address), add it to API_ALLOWED_HOSTS."
)


def normalize_host(name: str) -> str:
    """Lower-case a host name and drop IPv6 brackets (``[::1]`` -> ``::1``)."""

    name = name.strip().lower()
    if name.startswith("[") and name.endswith("]"):
        name = name[1:-1]
    return name


def host_from_header(value: str | None) -> str | None:
    """Return the host part of a Host header value, or ``None`` if malformed.

    ``127.0.0.1:8000`` -> ``127.0.0.1``, ``[::1]:8000`` -> ``::1``,
    ``localhost`` -> ``localhost``. A bare IPv6 address without brackets, and
    anything in brackets that is not an IPv6 address (``[localhost]``,
    ``[127.0.0.1]``), is not a valid Host header and is rejected.
    """

    if value is None:
        return None
    value = value.strip()
    if not value:
        return None
    if value.startswith("["):
        end = value.find("]")
        if end < 0:
            return None
        rest = value[end + 1 :]
        if rest and not (rest.startswith(":") and rest[1:].isdigit()):
            return None
        # Brackets are only for IPv6 literals: "[localhost]" or "[127.0.0.1]"
        # is malformed, not another spelling of an allowed name.
        inner = value[1:end]
        try:
            ipaddress.IPv6Address(inner)
        except ValueError:
            return None
        return normalize_host(inner)
    if value.count(":") > 1:
        return None
    host, sep, port = value.partition(":")
    if sep and not port.isdigit():
        return None
    return normalize_host(host) or None


class HostCheckMiddleware:
    """Answer 400 to HTTP/WebSocket requests for a Host that is not allowed."""

    def __init__(self, app: ASGIApp, allowed_hosts: Iterable[str]) -> None:
        self.app = app
        self.allowed_hosts = frozenset(normalize_host(h) for h in allowed_hosts if h.strip())

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return
        # A served request must carry exactly one Host authority. Reject duplicates
        # even when both values are equal; never rely on which value a server picks.
        host_values = [val for key, val in scope.get("headers", []) if key.lower() == b"host"]
        raw = host_values[0].decode("latin-1") if len(host_values) == 1 else None
        host = host_from_header(raw)
        if host is None or host not in self.allowed_hosts:
            if scope["type"] == "websocket":
                # An HTTP response is not a valid reply to a WebSocket handshake
                # on every server; closing before accept refuses it (HTTP 403).
                await receive()
                await send({"type": "websocket.close", "code": 1008})
                return
            await PlainTextResponse(REJECTION_MESSAGE, status_code=400)(scope, receive, send)
            return
        await self.app(scope, receive, send)


__all__ = ["HostCheckMiddleware", "host_from_header", "normalize_host"]
