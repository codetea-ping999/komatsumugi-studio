"""Run ACE Music V1 Flash in its own interpreter and hand the finished song back."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from pathlib import Path
import secrets
from tempfile import TemporaryDirectory
from typing import Any

import numpy as np

from .external_process import TIMEOUT_SECONDS, child_environment, log_tail, read_pcm, run_child

#: Flash rejects a description and lyrics that are longer than this together.
MAX_TEXT_CHARACTERS = 4_096


def run_ace_music_flash(
    runtime_obj: Mapping[str, Any],
    payload: Mapping[str, Any],
    *,
    should_stop: Callable[[], bool],
    timeout_seconds: float = TIMEOUT_SECONDS,
) -> tuple[np.ndarray, int, dict[str, Any]] | None:
    """Generate one song; return (channels x samples, rate, info), or ``None`` if stopped."""

    seed = payload.get("seed")
    if seed is None:
        # Chosen here so an unseeded song can still be reproduced.
        seed = secrets.randbelow(2**31)
    with TemporaryDirectory(prefix="ace_music_flash_", ignore_cleanup_errors=True) as tmp_dir:
        work_dir = Path(tmp_dir)
        log_path = work_dir / "generate.log"
        output_root = work_dir / "runs"
        command = [
            str(runtime_obj["python_executable"]),
            "-m",
            "acemusic.generate",
            "--models",
            str(runtime_obj["models_root"]),
            "--backend",
            "pytorch",
            # Flash's own captured-graph runtime, about four times as fast as plain
            # Transformers; its default on Windows is a third-party vLLM build.
            "--lm-backend",
            "nanovllm",
            # The released precision; this runtime would otherwise pack to 4 bits.
            "--bits",
            "16",
            # Staged, so the two models never share the GPU.
            "--staged",
            "--whole-song",
            "--abc",
            "--out",
            str(output_root),
            # "=" keeps text that starts with a dash from being read as an option.
            f"--caption={payload['prompt']}",
            f"--lyrics={payload.get('lyrics') or ''}",
            f"--duration={payload['duration_seconds']}",
            f"--seed={seed}",
        ]
        finished = run_child(
            command,
            label="ACE Music V1 Flash",
            cwd=Path(str(runtime_obj["project_root"])),
            env=child_environment(),
            log_path=log_path,
            should_stop=should_stop,
            timeout_seconds=timeout_seconds,
        )
        if not finished:
            return None
        songs = list(output_root.glob("*/music.wav"))
        if len(songs) != 1:
            raise RuntimeError(f"ACE Music V1 Flash returned no song: {log_tail(log_path)}")
        samples, sampling_rate = read_pcm(songs[0], label="ACE Music V1 Flash")
        return samples, sampling_rate, {"seed": seed}


__all__ = ["MAX_TEXT_CHARACTERS", "run_ace_music_flash"]
