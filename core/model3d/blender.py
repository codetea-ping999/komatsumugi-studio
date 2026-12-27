"""Find the Blender installed on this computer and run one script inside it.

Blender is never bundled or downloaded: it is started as a separate program,
without a window, without its network access and without the person's own
settings or add-ons.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from functools import lru_cache
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
from typing import Any, Literal

#: Oldest release line the scripts are written for (4.2 LTS).
MIN_VERSION = (4, 2)
_MAC_PATHS = (
    Path("/Applications/Blender.app/Contents/MacOS/Blender"),
    Path.home() / "Applications/Blender.app/Contents/MacOS/Blender",
)
_PROBE_SECONDS = 60
_POLL_SECONDS = 0.1
_LOG_TAIL_LINES = 12

BlenderProblem = Literal["not_found", "too_old", "not_working"]


@dataclass(frozen=True, slots=True)
class BlenderStatus:
    path: str | None
    version: str | None
    problem: BlenderProblem | None

    @property
    def available(self) -> bool:
        return self.problem is None


class BlenderError(RuntimeError):
    """Blender could not be started, or did not finish the work."""


def _candidates() -> list[Path]:
    configured = os.environ.get("BLENDER_PATH", "").strip()
    if configured:
        # An explicit choice is not second-guessed with another copy.
        return [Path(configured).expanduser()]
    found: list[Path] = []
    on_path = shutil.which("blender")
    if on_path:
        found.append(Path(on_path))
    if sys.platform == "darwin":
        found += _MAC_PATHS
    elif sys.platform == "win32":
        base = Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Blender Foundation"
        installs = [(_version_in(folder.name), folder) for folder in base.glob("Blender*")]
        found += [folder / "blender.exe" for _, folder in sorted(installs, reverse=True)]
    return [path for path in found if path.is_file()]


def _version_in(text: str) -> tuple[int, ...]:
    match = re.search(r"(\d+)\.(\d+)(?:\.(\d+))?", text)
    return tuple(int(part) for part in match.groups() if part) if match else ()


@lru_cache(maxsize=8)
def _probe(path: str, _changed_at: float) -> BlenderStatus:
    try:
        done = subprocess.run(  # noqa: S603 - argv only, never a shell
            [path, "--background", "--factory-startup", "--version"],
            capture_output=True,
            text=True,
            errors="replace",
            stdin=subprocess.DEVNULL,
            timeout=_PROBE_SECONDS,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return BlenderStatus(path, None, "not_working")
    match = re.search(r"^Blender (\d+\.\d+(?:\.\d+)?)", done.stdout, re.MULTILINE)
    if done.returncode != 0 or match is None:
        return BlenderStatus(path, None, "not_working")
    version = match.group(1)
    too_old = _version_in(version)[:2] < MIN_VERSION
    return BlenderStatus(path, version, "too_old" if too_old else None)


def find_blender() -> BlenderStatus:
    """The Blender to use, or why there is none."""

    first_problem: BlenderStatus | None = None
    for path in _candidates():
        try:
            status = _probe(str(path), path.stat().st_mtime)
        except OSError:
            continue
        if status.available:
            return status
        first_problem = first_problem or status
    return first_problem or BlenderStatus(None, None, "not_found")


def require_blender() -> BlenderStatus:
    status = find_blender()
    if status.available:
        return status
    oldest = ".".join(str(part) for part in MIN_VERSION)
    if status.problem == "too_old":
        raise BlenderError(f"Blender {status.version} is too old. Install {oldest} or newer.")
    if status.problem == "not_working":
        raise BlenderError(f"Blender at {status.path} did not start.")
    raise BlenderError(
        f"Blender was not found. Install Blender {oldest} or newer, or set BLENDER_PATH."
    )


def run_blender_script(
    script: str | Path,
    job: dict[str, Any],
    *,
    timeout_seconds: float,
    checkpoint: Callable[[], None] | None = None,
) -> dict[str, Any]:
    """Run ``script`` in Blender with ``job`` and return what it reports.

    The script gets two paths after ``--``: the job as JSON, and where to write
    its own JSON answer. ``checkpoint`` may raise to stop Blender early.
    """

    blender = require_blender()
    with TemporaryDirectory(prefix="studio-blender-") as folder:
        job_path = Path(folder) / "job.json"
        answer_path = Path(folder) / "answer.json"
        log_path = Path(folder) / "blender.log"
        job_path.write_text(json.dumps(job), encoding="utf-8")
        command = [
            str(blender.path),
            "--background",
            "--factory-startup",
            "--disable-autoexec",
            "--offline-mode",
            "--python-exit-code",
            "1",
            "--python",
            str(Path(script).resolve()),
            "--",
            str(job_path),
            str(answer_path),
        ]
        # This process' own Python settings would break Blender's Python.
        environment = {
            key: value for key, value in os.environ.items() if not key.startswith("PYTHON")
        }
        deadline = time.monotonic() + timeout_seconds
        with log_path.open("wb") as log:
            try:
                process = subprocess.Popen(  # noqa: S603 - argv only, never a shell
                    command,
                    stdin=subprocess.DEVNULL,
                    stdout=log,
                    stderr=subprocess.STDOUT,
                    env=environment,
                    cwd=folder,
                )
            except OSError as exc:
                raise BlenderError(f"Blender could not be started: {exc}") from exc
            try:
                while process.poll() is None:
                    if checkpoint is not None:
                        checkpoint()
                    if time.monotonic() > deadline:
                        raise BlenderError(
                            f"Blender did not finish in {timeout_seconds:g} seconds."
                        )
                    time.sleep(_POLL_SECONDS)
            finally:
                if process.poll() is None:
                    process.kill()
                    process.wait()
        try:
            answer = json.loads(answer_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            answer = None
        if process.returncode != 0 or not isinstance(answer, dict):
            lines = log_path.read_text(encoding="utf-8", errors="replace").strip().splitlines()
            tail = "\n".join(lines[-_LOG_TAIL_LINES:])
            raise BlenderError(f"Blender stopped with exit code {process.returncode}.\n{tail}")
        return answer


__all__ = [
    "BlenderError",
    "BlenderStatus",
    "MIN_VERSION",
    "find_blender",
    "require_blender",
    "run_blender_script",
]
