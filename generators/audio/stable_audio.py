"""Run Stable Audio 3 in its own interpreter and hand the finished clip back.

``scripts/run_stable_audio_bridge.py`` runs inside that interpreter; see
``external_process.py`` for why it is a separate process.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
import json
from pathlib import Path
import secrets
from tempfile import TemporaryDirectory
from typing import Any

import numpy as np

from .external_process import TIMEOUT_SECONDS, child_environment, log_tail, read_pcm, run_child


def run_stable_audio_3(
    runtime_obj: Mapping[str, Any],
    payload: Mapping[str, Any],
    *,
    should_stop: Callable[[], bool],
    timeout_seconds: float = TIMEOUT_SECONDS,
) -> tuple[np.ndarray, int, dict[str, Any]] | None:
    """Generate one clip; return (channels x samples, rate, info), or ``None`` if stopped."""

    with TemporaryDirectory(prefix="stable_audio_", ignore_cleanup_errors=True) as tmp_dir:
        work_dir = Path(tmp_dir)
        clip_path = work_dir / "clip.wav"
        request_path = work_dir / "request.json"
        response_path = work_dir / "response.json"
        log_path = work_dir / "bridge.log"
        seed = payload.get("seed")
        request_path.write_text(
            json.dumps(
                {
                    "model_dir": runtime_obj["models_root"],
                    "output_path": str(clip_path),
                    "prompt": payload["prompt"],
                    "duration_seconds": payload["duration_seconds"],
                    "inference_steps": payload["inference_steps"],
                    # Chosen here so an unseeded clip can still be reproduced.
                    "seed": secrets.randbelow(2**31) if seed is None else seed,
                }
            ),
            encoding="utf-8",
        )
        finished = run_child(
            [
                str(runtime_obj["python_executable"]),
                str(runtime_obj["bridge_script"]),
                "--request-file",
                str(request_path),
                "--response-file",
                str(response_path),
            ],
            label="Stable Audio 3",
            cwd=work_dir,
            env=child_environment(),
            log_path=log_path,
            should_stop=should_stop,
            timeout_seconds=timeout_seconds,
        )
        if not finished:
            return None
        if not response_path.is_file():
            raise RuntimeError(f"Stable Audio 3 returned no result: {log_tail(log_path)}")
        info = json.loads(response_path.read_text(encoding="utf-8"))
        samples, sampling_rate = read_pcm(clip_path, label="Stable Audio 3")
        return samples, sampling_rate, info


__all__ = ["run_stable_audio_3"]
