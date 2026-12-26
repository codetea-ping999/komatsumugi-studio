"""Hashed per-device API tokens, stored in a small JSON file.

A token is 256 bits of randomness, so a plain SHA-256 digest is enough to keep
the file useless to a reader (there is nothing to brute-force). Only the digest
is persisted; the plaintext exists in memory once, at creation.

The file is written by the operator CLI (``scripts/device_tokens.py``) while
the API process reads it, so :meth:`DeviceTokenStore.verify` re-reads the file
whenever it changes on disk. A token revoked from the CLI therefore stops
working on the very next request, without restarting the API.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime
import errno
import hashlib
import hmac
import json
import os
from pathlib import Path
import secrets
import sys
from threading import Lock
import time
from typing import Any, BinaryIO

from core.storage.json_files import ensure_utc, utc_now, write_json_atomic

TOKEN_PREFIX = "cas_"
_FORMAT_VERSION = 1
_MAX_NAME_LENGTH = 80
_MAX_TOKEN_LENGTH = 256


class DeviceTokenError(ValueError):
    """Raised for an invalid token name or a token id that does not exist."""


LOCK_TIMEOUT_SECONDS = 10.0
_LOCK_POLL_SECONDS = 0.05


class _LockBusy(Exception):
    """Another process holds the lock right now. Retrying can succeed."""


def _try_lock(handle: BinaryIO) -> None:
    """Take the lock without waiting.

    Raises ``_LockBusy`` only for contention. Any other ``OSError`` (a broken
    disk, a missing permission) is permanent, so it propagates instead of being
    retried until the deadline.
    """

    if sys.platform == "win32":
        import msvcrt

        handle.seek(0)
        try:
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError as exc:
            # A lock held by another process shows up as EACCES, EDEADLOCK or
            # ERROR_LOCK_VIOLATION (33).
            if exc.errno in (errno.EACCES, errno.EDEADLOCK) or getattr(exc, "winerror", 0) == 33:
                raise _LockBusy from exc
            raise
        return
    import fcntl

    try:
        fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError as exc:
        raise _LockBusy from exc


def _acquire(
    handle: BinaryIO,
    *,
    timeout: float,
    try_lock: Callable[[BinaryIO], None] = _try_lock,
    sleep: Callable[[float], None] = time.sleep,
    monotonic: Callable[[], float] = time.monotonic,
) -> None:
    """Poll for the lock until ``timeout`` seconds pass.

    Only contention is retried. A permanent error, or the deadline passing,
    becomes a ``DeviceTokenError`` so ``create`` and ``revoke`` (an emergency
    revoke, in particular) always finish instead of hanging.
    """

    deadline = monotonic() + timeout
    while True:
        try:
            try_lock(handle)
            return
        except _LockBusy:
            if monotonic() >= deadline:
                raise DeviceTokenError(
                    f"Timed out after {timeout:g}s waiting for the device token file lock."
                ) from None
            sleep(_LOCK_POLL_SECONDS)
        except OSError as exc:
            raise DeviceTokenError(f"Could not lock the device token file: {exc}") from exc


def _unlock_handle(handle: BinaryIO) -> None:
    try:
        if sys.platform == "win32":
            import msvcrt

            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl

            fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
    except OSError:
        pass  # Closing the handle releases the lock anyway.


@contextmanager
def interprocess_lock(token_file: Path, *, timeout: float | None = None) -> Iterator[None]:
    """Hold an OS lock on a sidecar file so CLI runs and the API do not interleave.

    ``os.replace`` makes each write atomic, but a read-modify-write is not: two
    processes that read the same snapshot would each write back a file that is
    missing the other's change, which could resurrect a revoked token. The
    lock file is never deleted, so every process locks the same inode.
    """

    lock_path = token_file.with_name(token_file.name + ".lock")
    try:
        lock_path.parent.mkdir(parents=True, exist_ok=True)
        handle = open(lock_path, "a+b")
    except OSError as exc:
        raise DeviceTokenError(f"Could not open the device token lock file: {exc}") from exc
    with handle:
        _acquire(handle, timeout=LOCK_TIMEOUT_SECONDS if timeout is None else timeout)
        try:
            yield
        finally:
            _unlock_handle(handle)


@dataclass(frozen=True, slots=True)
class DeviceToken:
    """One stored token. ``token_hash`` is the SHA-256 hex digest, never the token."""

    id: str
    name: str
    token_hash: str
    created_at: datetime
    revoked_at: datetime | None = None

    @property
    def revoked(self) -> bool:
        return self.revoked_at is not None

    def to_public_dict(self) -> dict[str, Any]:
        """Describe the token without its hash (safe to print or log)."""

        return {
            "id": self.id,
            "name": self.name,
            "created_at": self.created_at.isoformat(),
            "revoked_at": self.revoked_at.isoformat() if self.revoked_at else None,
        }


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def default_store_path() -> Path:
    """Where the token file lives: next to the job database unless overridden."""

    configured = os.getenv("DEVICE_TOKENS_PATH", "").strip()
    if configured:
        return Path(configured)
    return Path(os.getenv("DB_PATH", "data/jobs.db")).parent / "device_tokens.json"


class DeviceTokenStore:
    def __init__(self, path: str | Path | None = None) -> None:
        self._path = Path(path) if path is not None else default_store_path()
        self._lock = Lock()
        self._signature: tuple[int, int, int] | None = None
        self._by_hash: dict[str, DeviceToken] = {}

    @property
    def path(self) -> Path:
        return self._path

    def create(self, name: str) -> tuple[DeviceToken, str]:
        """Store a new token and return it with its plaintext (shown only now)."""

        clean_name = " ".join(name.split())
        if not clean_name:
            raise DeviceTokenError("A device name is required.")
        if len(clean_name) > _MAX_NAME_LENGTH:
            raise DeviceTokenError(f"A device name is at most {_MAX_NAME_LENGTH} characters.")

        plaintext = TOKEN_PREFIX + secrets.token_urlsafe(32)
        with self._lock, interprocess_lock(self._path):
            records = self._read_file()
            existing_ids = {record.id for record in records}
            token_id = secrets.token_hex(4)
            while token_id in existing_ids:
                token_id = secrets.token_hex(4)
            record = DeviceToken(
                id=token_id,
                name=clean_name,
                token_hash=hash_token(plaintext),
                created_at=utc_now(),
            )
            self._write_file([*records, record])
        return record, plaintext

    def list_tokens(self) -> list[DeviceToken]:
        with self._lock:
            return self._read_file()

    def revoke(self, token_id: str) -> DeviceToken:
        """Revoke a token. Revoking an already revoked token keeps its first time."""

        with self._lock, interprocess_lock(self._path):
            records = self._read_file()
            for index, record in enumerate(records):
                if record.id != token_id:
                    continue
                if record.revoked:
                    return record
                revoked = DeviceToken(
                    id=record.id,
                    name=record.name,
                    token_hash=record.token_hash,
                    created_at=record.created_at,
                    revoked_at=utc_now(),
                )
                records[index] = revoked
                self._write_file(records)
                return revoked
        raise DeviceTokenError(f"No device token with id {token_id!r}.")

    def verify(self, plaintext: str) -> DeviceToken | None:
        """Return the active token matching ``plaintext``, or ``None``."""

        if not plaintext or len(plaintext) > _MAX_TOKEN_LENGTH:
            return None
        digest = hash_token(plaintext)
        with self._lock:
            self._refresh()
            record = self._by_hash.get(digest)
        if record is None or record.revoked:
            return None
        # The dict lookup already matched the digest; compare again in constant
        # time so the check does not depend on how the lookup behaves.
        if not hmac.compare_digest(record.token_hash, digest):
            return None
        return record

    def _refresh(self) -> None:
        try:
            stat = self._path.stat()
        except FileNotFoundError:
            self._signature = None
            self._by_hash = {}
            return
        except OSError as exc:
            raise DeviceTokenError(f"Device token file {self._path} is unreadable: {exc}") from exc
        signature = (stat.st_mtime_ns, stat.st_size, stat.st_ino)
        if signature == self._signature:
            return
        records = self._read_file()
        self._by_hash = {record.token_hash: record for record in records}
        # The signature was taken before the read, so a write that lands in
        # between changes it and the next call reads again.
        self._signature = signature

    def _read_file(self) -> list[DeviceToken]:
        try:
            raw = self._path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return []
        except (OSError, UnicodeDecodeError) as exc:
            raise DeviceTokenError(f"Device token file {self._path} is unreadable: {exc}") from exc
        # Fail closed on anything unexpected: an unreadable file must not
        # silently mean "no tokens", or the CLI would overwrite it.
        try:
            return _parse_payload(json.loads(raw))
        except (ValueError, KeyError, TypeError, AttributeError) as exc:
            raise DeviceTokenError(f"Device token file {self._path} is invalid: {exc}") from exc

    def _write_file(self, records: list[DeviceToken]) -> None:
        payload = {
            "version": _FORMAT_VERSION,
            "tokens": [
                {
                    "id": record.id,
                    "name": record.name,
                    "token_hash": record.token_hash,
                    "created_at": record.created_at.isoformat(),
                    "revoked_at": record.revoked_at.isoformat() if record.revoked_at else None,
                }
                for record in records
            ],
        }
        # write_json_atomic goes through mkstemp, so the file is created 0600.
        write_json_atomic(self._path, payload)
        self._signature = None


def _parse_payload(payload: Any) -> list[DeviceToken]:
    if not isinstance(payload, dict):
        raise ValueError("the top level must be an object")
    if payload.get("version") != _FORMAT_VERSION:
        raise ValueError(f"unsupported version {payload.get('version')!r}")
    items = payload.get("tokens")
    if not isinstance(items, list):
        raise ValueError("'tokens' must be a list")
    records = [_record_from_json(item) for item in items]
    if len({record.id for record in records}) != len(records):
        raise ValueError("duplicate token ids")
    if len({record.token_hash for record in records}) != len(records):
        raise ValueError("duplicate token hashes")
    return records


def _text_field(item: dict[str, Any], key: str) -> str:
    value = item[key]
    if not isinstance(value, str) or not value:
        raise ValueError(f"{key!r} must be a non-empty string")
    return value


def _record_from_json(item: Any) -> DeviceToken:
    if not isinstance(item, dict):
        raise ValueError("each token must be an object")
    revoked_at = item["revoked_at"]
    if revoked_at is not None and not isinstance(revoked_at, str):
        raise ValueError("'revoked_at' must be a string or null")
    return DeviceToken(
        id=_text_field(item, "id"),
        name=_text_field(item, "name"),
        token_hash=_text_field(item, "token_hash"),
        created_at=ensure_utc(datetime.fromisoformat(_text_field(item, "created_at"))),
        revoked_at=(
            ensure_utc(datetime.fromisoformat(revoked_at)) if revoked_at is not None else None
        ),
    )
