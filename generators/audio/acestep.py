"""Run ACE-Step in its own interpreter and hand the finished clip back.

ACE-Step pins a different Python and torch from the Studio, so it cannot be
imported here. ``scripts/run_acestep_bridge.py`` runs inside the ACE-Step
interpreter instead and exits after one clip, which also returns its GPU memory.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import time
from typing import Any
import wave

import numpy as np

_POLL_SECONDS = 0.2
_TIMEOUT_SECONDS = 1_800.0
_ERROR_TAIL_LINES = 12


def run_acestep_bridge(
    runtime_obj: Mapping[str, Any],
    payload: Mapping[str, Any],
    *,
    should_stop: Callable[[], bool],
    timeout_seconds: float = _TIMEOUT_SECONDS,
) -> tuple[np.ndarray, int, dict[str, Any]] | None:
    """Generate one clip; return (channels x samples, rate, info), or ``None`` if stopped."""

    with TemporaryDirectory(prefix="acestep_") as tmp_dir:
        work_dir = Path(tmp_dir)
        clip_path = work_dir / "clip.wav"
        request_path = work_dir / "request.json"
        response_path = work_dir / "response.json"
        log_path = work_dir / "bridge.log"
        request_path.write_text(
            json.dumps(
                {
                    **payload,
                    "project_root": runtime_obj["project_root"],
                    "model_name": runtime_obj["model_name"],
                    "output_path": str(clip_path),
                    "output_format": "wav",
                }
            ),
            encoding="utf-8",
        )

        # A log file rather than pipes: ACE-Step is chatty, and an unread pipe
        # would fill up and deadlock the child while we poll for cancellation.
        with log_path.open("wb") as log_file:
            process = subprocess.Popen(
                [
                    str(runtime_obj["python_executable"]),
                    str(runtime_obj["bridge_script"]),
                    "--request-file",
                    str(request_path),
                    "--response-file",
                    str(response_path),
                ],
                stdin=subprocess.DEVNULL,
                stdout=log_file,
                stderr=subprocess.STDOUT,
                cwd=str(runtime_obj["project_root"]),
                env=_bridge_environment(runtime_obj),
            )
            try:
                deadline = time.monotonic() + timeout_seconds
                while process.poll() is None:
                    if should_stop():
                        return None
                    if time.monotonic() > deadline:
                        raise RuntimeError(
                            f"ACE-Step did not finish within {timeout_seconds:g} seconds."
                        )
                    time.sleep(_POLL_SECONDS)
            finally:
                if process.poll() is None:
                    process.kill()
                process.wait()

        if process.returncode != 0 or not response_path.is_file():
            raise RuntimeError(
                f"ACE-Step failed (exit code {process.returncode}): {_log_tail(log_path)}"
            )
        info = json.loads(response_path.read_text(encoding="utf-8"))
        samples, sampling_rate = _read_pcm16(clip_path)
        return samples, sampling_rate, info


def _bridge_environment(runtime_obj: Mapping[str, Any]) -> dict[str, str]:
    env = os.environ.copy()
    # The Studio's own path would shadow ACE-Step's pinned packages.
    env.pop("PYTHONPATH", None)
    entries = [str(entry) for entry in runtime_obj.get("pythonpath_entries") or []]
    if entries:
        env["PYTHONPATH"] = os.pathsep.join(entries)
    env["PYTHONUTF8"] = "1"
    # ACE-Step downloads whatever is missing; generation must stay local.
    env["HF_HUB_OFFLINE"] = "1"
    env["TRANSFORMERS_OFFLINE"] = "1"
    return env


def _log_tail(log_path: Path) -> str:
    lines = log_path.read_text(encoding="utf-8", errors="replace").splitlines()
    tail = [line.strip() for line in lines if line.strip()][-_ERROR_TAIL_LINES:]
    return "\n".join(tail) or "no output"


def _read_pcm16(path: Path) -> tuple[np.ndarray, int]:
    with wave.open(str(path), "rb") as wav_file:
        if wav_file.getsampwidth() != 2:
            raise RuntimeError("ACE-Step must return 16-bit PCM audio.")
        channels = wav_file.getnchannels()
        sampling_rate = wav_file.getframerate()
        frames = wav_file.readframes(wav_file.getnframes())
    samples = np.frombuffer(frames, dtype="<i2").reshape(-1, channels).T
    return samples.astype(np.float32) / 32_768.0, sampling_rate


__all__ = ["run_acestep_bridge"]
