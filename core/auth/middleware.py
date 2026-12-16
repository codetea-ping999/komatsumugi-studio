"""ASGI middleware that requires a per-device bearer token on every route.

It wraps the whole application, so the ``/outputs`` static mount and the web UI
mount are covered the same way as the API routers.

Loopback stays open for local development, but only when the request really
came straight from a local client. A reverse proxy on the same machine (such as
``tailscale serve``) also connects from loopback, and it marks the request with
forwarding headers; those requests are treated as remote and need a token.

Trust boundary: the exemption rests on those headers. A local relay that
forwards remote traffic over loopback *without* adding any forwarding header
cannot be told apart from a local client and is let through. If such a relay
can exist on the machine, turn the exemption off with
``DEVICE_TOKEN_ALLOW_LOOPBACK=false`` so loopback callers need a token too.
"""

from __future__ import annotations

import ipaddress
import json
from typing import Any

from starlette.types import ASGIApp, Message, Receive, Scope, Send

from core.auth.device_tokens import DeviceTokenError, DeviceTokenStore

# Headers a reverse proxy adds. Any one of them means "not a direct local call".
_PROXY_HEADERS = frozenset(
    {
        b"forwarded",
        b"x-forwarded-for",
        b"x-forwarded-host",
        b"x-forwarded-proto",
        b"x-real-ip",
        b"via",
    }
)
_PROXY_HEADER_PREFIXES = (b"tailscale-",)

ERROR_TOKEN_REQUIRED = "device_token_required"
ERROR_TOKEN_INVALID = "device_token_invalid"
ERROR_STORE_UNAVAILABLE = "device_token_store_unavailable"

_MESSAGES = {
    ERROR_TOKEN_REQUIRED: "A device token is required. Send it as 'Authorization: Bearer <token>'.",
    ERROR_TOKEN_INVALID: "The device token is not valid, or it has been revoked.",
    ERROR_STORE_UNAVAILABLE: "The device token file could not be read, so requests are refused.",
}


def error_body(code: str) -> dict[str, Any]:
    """The stable error body. Clients should branch on ``detail.code``."""

    return {"detail": {"code": code, "message": _MESSAGES[code]}}


def is_direct_loopback(scope: Scope) -> bool:
    """True for a local client that did not come through a reverse proxy."""

    client = scope.get("client")
    if not client:
        return False
    try:
        address = ipaddress.ip_address(client[0])
    except ValueError:
        return False
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped is not None:
        address = address.ipv4_mapped
    if not address.is_loopback:
        return False
    for name, _ in scope.get("headers", []):
        if name in _PROXY_HEADERS or name.startswith(_PROXY_HEADER_PREFIXES):
            return False
    return True


def _bearer_token(scope: Scope) -> str | None:
    for name, value in scope.get("headers", []):
        if name != b"authorization":
            continue
        scheme, _, credentials = value.decode("latin-1").partition(" ")
        if scheme.lower() == "bearer" and credentials.strip():
            return credentials.strip()
        return None
    return None


class DeviceTokenMiddleware:
    def __init__(
        self, app: ASGIApp, *, store: DeviceTokenStore, allow_loopback: bool = True
    ) -> None:
        self.app = app
        self.store = store
        self.allow_loopback = allow_loopback

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in ("http", "websocket") or (
            self.allow_loopback and is_direct_loopback(scope)
        ):
            await self.app(scope, receive, send)
            return

        token = _bearer_token(scope)
        if token is None:
            await self._reject(scope, receive, send, 401, ERROR_TOKEN_REQUIRED)
            return
        try:
            record = self.store.verify(token)
        except DeviceTokenError:
            await self._reject(scope, receive, send, 503, ERROR_STORE_UNAVAILABLE)
            return
        if record is None:
            await self._reject(scope, receive, send, 401, ERROR_TOKEN_INVALID)
            return
        scope.setdefault("state", {})["device_token_id"] = record.id
        await self.app(scope, receive, send)

    async def _reject(
        self, scope: Scope, receive: Receive, send: Send, status: int, code: str
    ) -> None:
        if scope["type"] == "websocket":
            # Refuse the handshake with an HTTP response when the server supports
            # it; the close below is the fallback for servers that do not.
            await receive()
            await send({"type": "websocket.close", "code": 1008})
            return
        body = json.dumps(error_body(code)).encode("utf-8")
        headers = [
            (b"content-type", b"application/json"),
            (b"content-length", str(len(body)).encode("ascii")),
            (b"cache-control", b"no-store"),
        ]
        if status == 401:
            headers.append((b"www-authenticate", b'Bearer realm="creative-ai-studio"'))
        start: Message = {"type": "http.response.start", "status": status, "headers": headers}
        await send(start)
        await send({"type": "http.response.body", "body": body})
