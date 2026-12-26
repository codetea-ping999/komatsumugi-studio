"""Run ACE-Step in its own interpreter and hand the finished clip back.

``scripts/run_acestep_bridge.py`` runs inside the ACE-Step interpreter; see
``external_process.py`` for why it is a separate process.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

import numpy as np

from .external_process import (
    TIMEOUT_SECONDS,
    child_environment,
    concrete_seed,
    log_tail,
    read_pcm,
    run_child,
)


def run_acestep_bridge(
    runtime_obj: Mapping[str, Any],
    payload: Mapping[str, Any],
    *,
    should_stop: Callable[[], bool],
    timeout_seconds: float = TIMEOUT_SECONDS,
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
                    "seed": concrete_seed(payload.get("seed")),
                    "project_root": runtime_obj["project_root"],
                    "model_name": runtime_obj["model_name"],
                    "output_path": str(clip_path),
                    "output_format": "wav",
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
            label="ACE-Step",
            cwd=Path(str(runtime_obj["project_root"])),
            env=child_environment(
                [str(entry) for entry in runtime_obj.get("pythonpath_entries") or []]
            ),
            log_path=log_path,
            should_stop=should_stop,
            timeout_seconds=timeout_seconds,
        )
        if not finished:
            return None
        if not response_path.is_file():
            raise RuntimeError(f"ACE-Step returned no result: {log_tail(log_path)}")
        info = json.loads(response_path.read_text(encoding="utf-8"))
        samples, sampling_rate = read_pcm(clip_path, label="ACE-Step")
        return samples, sampling_rate, info


__all__ = ["run_acestep_bridge"]
