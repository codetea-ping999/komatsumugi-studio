"""Strict parsing of the device-token environment switches.

An authentication setting that is misspelled must not quietly mean "off". An
unset variable keeps its default; a variable that is set to anything else than a
known true/false word stops the API at startup with a message that names it.
"""

from __future__ import annotations

import os

_TRUE_WORDS = frozenset({"1", "true", "yes", "on"})
_FALSE_WORDS = frozenset({"0", "false", "no", "off"})


class DeviceTokenConfigError(ValueError):
    """An environment switch for device-token authentication has an unknown value."""


def env_flag(name: str, *, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None:
        return default
    word = raw.strip().lower()
    if word in _TRUE_WORDS:
        return True
    if word in _FALSE_WORDS:
        return False
    raise DeviceTokenConfigError(
        f"{name}={raw!r} is not a valid setting. Use one of: "
        f"{', '.join(sorted(_TRUE_WORDS))} (on) or {', '.join(sorted(_FALSE_WORDS))} (off), "
        "or leave it unset."
    )


def require_device_token_from_env() -> bool:
    return env_flag("REQUIRE_DEVICE_TOKEN", default=False)


def allow_loopback_from_env() -> bool:
    return env_flag("DEVICE_TOKEN_ALLOW_LOOPBACK", default=True)
