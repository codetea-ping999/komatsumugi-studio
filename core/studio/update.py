"""Find, verify and set up a newer release next to this one. Standard library only.

A new release never goes on top of the old one: it gets its own folder, and the
old folder stays as the way back. The only requests go to GitHub, and only when
the user asks for them.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import ssl
import subprocess
import sys
import tarfile
import tempfile
import urllib.error
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import IO, Any

from core.studio.layout import StudioManageError, version_key

LATEST_RELEASE_URL = (
    "https://api.github.com/repos/codetea-ping999/komatsumugi-studio/releases/latest"
)
_TIMEOUT_SECONDS = 20
_CHUNK = 1024 * 1024
#: The artifact is tens of megabytes; anything near this size is not one.
_MAX_DOWNLOAD_BYTES = 1024**3
SUPPORTED_PYTHON = ((3, 10), (3, 15))  # up to, not including, 3.15

Opener = Callable[[str], IO[bytes]]


@dataclass(frozen=True)
class Release:
    version: str
    page_url: str
    archive_url: str
    checksums_url: str

    @property
    def folder_name(self) -> str:
        return f"creative-ai-studio-v{self.version}"


def _open(url: str) -> IO[bytes]:
    if not url.startswith("https://"):
        raise StudioManageError("update_failed", f"Refusing a download that is not https: {url}")
    context = ssl.create_default_context()
    try:
        import certifi  # python.org builds for macOS ship without root certificates
    except ImportError:
        pass
    else:
        context.load_verify_locations(certifi.where())
    request = urllib.request.Request(url, headers={"User-Agent": "creative-ai-studio-updater"})
    return urllib.request.urlopen(request, timeout=_TIMEOUT_SECONDS, context=context)  # noqa: S310


def latest_release(*, opener: Opener = _open) -> Release:
    """The newest published release. Drafts and candidates are not offered."""

    try:
        with opener(LATEST_RELEASE_URL) as response:
            payload: Any = json.loads(response.read(4 * _CHUNK))
    except (OSError, ValueError) as exc:  # URLError is an OSError
        raise StudioManageError(
            "update_unreachable", f"GitHub could not be asked for new versions: {exc}",
            status_code=502,
        ) from exc
    try:
        version = str(payload["tag_name"]).removeprefix("v")
        version_key(version)
        assets = {item["name"]: item["browser_download_url"] for item in payload["assets"]}
        return Release(
            version=version,
            page_url=str(payload["html_url"]),
            archive_url=assets[f"creative-ai-studio-v{version}.tar.gz"],
            checksums_url=assets["SHA256SUMS"],
        )
    except (KeyError, TypeError, ValueError) as exc:
        raise StudioManageError(
            "update_unreachable", "GitHub's answer does not describe a release.", status_code=502
        ) from exc


def is_newer(release: Release, current: str) -> bool:
    return version_key(release.version) > version_key(current)


def download_release(release: Release, folder: Path, *, opener: Opener = _open) -> Path:
    """Fetch the archive into ``folder`` and check it against SHA256SUMS."""

    archive = folder / f"{release.folder_name}.tar.gz"
    digest = hashlib.sha256()
    try:
        with opener(release.checksums_url) as response:
            checksums = response.read(_CHUNK).decode("utf-8")
        with opener(release.archive_url) as response, archive.open("wb") as handle:
            size = 0
            while chunk := response.read(_CHUNK):
                size += len(chunk)
                if size > _MAX_DOWNLOAD_BYTES:
                    raise StudioManageError("update_failed", "The download is far too large.")
                digest.update(chunk)
                handle.write(chunk)
    except (OSError, UnicodeDecodeError) as exc:
        raise StudioManageError("update_failed", f"The download failed: {exc}") from exc
    expected = re.search(
        rf"^([0-9a-f]{{64}})\s+\*?{re.escape(archive.name)}\s*$", checksums, re.MULTILINE
    )
    if expected is None or expected[1] != digest.hexdigest():
        raise StudioManageError(
            "checksum_mismatch", "The download does not match SHA256SUMS, so it was not used."
        )
    return archive


def extract_release(archive: Path, release: Release, parent: Path) -> Path:
    """Unpack into ``parent/creative-ai-studio-v<version>``, which must not exist."""

    final = parent / release.folder_name
    if final.exists():
        raise StudioManageError("folder_exists", f"{final} already exists.", status_code=409)
    if not hasattr(tarfile, "data_filter"):
        raise StudioManageError(
            "python_too_old", "This Python cannot unpack archives safely. Use a newer 3.12."
        )
    working = Path(tempfile.mkdtemp(prefix=f".{release.folder_name}.", dir=parent))
    try:
        with tarfile.open(archive, "r:gz") as bundle:
            bundle.extractall(working, filter="data")
        unpacked = working / release.folder_name
        if [item.name for item in working.iterdir()] != [release.folder_name]:
            raise StudioManageError("update_failed", "The archive has an unexpected layout.")
        if (unpacked / "VERSION").read_text(encoding="utf-8").strip() != release.version:
            raise StudioManageError("update_failed", "The archive holds another version.")
        unpacked.rename(final)
    except (OSError, tarfile.TarError) as exc:
        raise StudioManageError("update_failed", f"Unpacking failed: {exc}") from exc
    finally:
        shutil.rmtree(working, ignore_errors=True)
    return final


def venv_python(root: Path) -> Path:
    return root / "venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")


def create_environment(root: Path) -> None:
    """Make ``venv`` in a new Studio folder and install the pinned packages."""

    lowest, too_new = SUPPORTED_PYTHON
    if not lowest <= sys.version_info[:2] < too_new:
        raise StudioManageError(
            "python_unsupported", "Run this with Python 3.10 to 3.14 (3.12 is recommended)."
        )
    python = str(venv_python(root))
    for command in (
        [sys.executable, "-m", "venv", str(root / "venv")],
        [python, "-m", "pip", "install", "--upgrade", "pip"],
        [python, "-m", "pip", "install", "-r", "requirements.txt", "-c", "constraints.txt"],
    ):
        if subprocess.run(command, cwd=root, check=False).returncode != 0:  # noqa: S603
            raise StudioManageError(
                "environment_failed", f"This step failed: {' '.join(command)}"
            )


__all__ = [
    "LATEST_RELEASE_URL",
    "Release",
    "create_environment",
    "download_release",
    "extract_release",
    "is_newer",
    "latest_release",
    "venv_python",
]
