"""Run a music model that needs its own interpreter as a child process.

Such models pin a different Python and torch from the Studio, so they cannot be
imported here. One child makes one clip and exits, which returns its GPU memory.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
import os
from pathlib import Path
import signal
import subprocess
import sys
import time
import wave

import numpy as np

POLL_SECONDS = 0.2
TIMEOUT_SECONDS = 1_800.0
_ERROR_TAIL_LINES = 12


def run_child(
    command: Sequence[str],
    *,
    label: str,
    cwd: Path,
    env: Mapping[str, str],
    log_path: Path,
    should_stop: Callable[[], bool],
    timeout_seconds: float = TIMEOUT_SECONDS,
) -> bool:
    """Wait for ``command``; return ``False`` if stopped, raise if it failed."""

    # A log file rather than pipes: these runtimes are chatty, and an unread
    # pipe would fill up and deadlock the child while we poll for cancellation.
    with log_path.open("wb") as log_file:
        process = subprocess.Popen(
            list(command),
            stdin=subprocess.DEVNULL,
            stdout=log_file,
            stderr=subprocess.STDOUT,
            cwd=str(cwd),
            env=dict(env),
            start_new_session=sys.platform != "win32",
        )
        try:
            deadline = time.monotonic() + timeout_seconds
            while process.poll() is None:
                if should_stop():
                    return False
                if time.monotonic() > deadline:
                    raise RuntimeError(
                        f"{label} did not finish within {timeout_seconds:g} seconds."
                    )
                time.sleep(POLL_SECONDS)
        finally:
            if process.poll() is None:
                _kill_tree(process)
            process.wait()

    if process.returncode != 0:
        raise RuntimeError(
            f"{label} failed (exit code {process.returncode}): {log_tail(log_path)}"
        )
    return True


def child_environment(import_paths: Sequence[str] = ()) -> dict[str, str]:
    """The Studio's environment without its own import path, and offline."""

    env = os.environ.copy()
    # The Studio's own path would shadow the child's pinned packages.
    env.pop("PYTHONPATH", None)
    if import_paths:
        env["PYTHONPATH"] = os.pathsep.join(import_paths)
    env["PYTHONUTF8"] = "1"
    # These runtimes download whatever is missing; generation must stay local.
    env["HF_HUB_OFFLINE"] = "1"
    env["TRANSFORMERS_OFFLINE"] = "1"
    return env


def log_tail(log_path: Path) -> str:
    lines = log_path.read_text(encoding="utf-8", errors="replace").splitlines()
    tail = [line.strip() for line in lines if line.strip()][-_ERROR_TAIL_LINES:]
    return "\n".join(tail) or "no output"


def read_pcm(path: Path, *, label: str) -> tuple[np.ndarray, int]:
    """Read 16- or 24-bit PCM as float32, channels x samples."""

    with wave.open(str(path), "rb") as wav_file:
        width = wav_file.getsampwidth()
        channels = wav_file.getnchannels()
        sampling_rate = wav_file.getframerate()
        frames = wav_file.readframes(wav_file.getnframes())
    if width == 2:
        samples = np.frombuffer(frames, dtype="<i2").astype(np.float32) / 32_768.0
    elif width == 3:
        # Place each 3-byte sample in the high bytes of an int32 to keep its sign.
        padded = np.zeros((len(frames) // 3, 4), dtype=np.uint8)
        padded[:, 1:] = np.frombuffer(frames, dtype=np.uint8).reshape(-1, 3)
        samples = (padded.reshape(-1).view("<i4") / 2_147_483_648.0).astype(np.float32)
    else:
        raise RuntimeError(f"{label} must return 16-bit or 24-bit PCM audio.")
    return samples.reshape(-1, channels).T, sampling_rate


def _kill_tree(process: subprocess.Popen[bytes]) -> None:
    """Kill the child and its own workers, which would otherwise keep the GPU."""

    if sys.platform == "win32":
        subprocess.run(
            ["taskkill", "/T", "/F", "/PID", str(process.pid)],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
    else:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    if process.poll() is None:
        process.kill()


__all__ = ["child_environment", "log_tail", "read_pcm", "run_child"]
