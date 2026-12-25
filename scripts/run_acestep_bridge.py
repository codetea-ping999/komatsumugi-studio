#!/usr/bin/env python3
"""Bridge script that runs the locally copied ACE-Step runtime in a side interpreter."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
import wave


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run ACE-Step generation from a JSON payload.")
    parser.add_argument("--request-file", required=True, help="Path to the input JSON payload.")
    parser.add_argument("--response-file", required=True, help="Path for the output JSON payload.")
    return parser.parse_args()


def _read_request(path: str) -> dict[str, object]:
    request_path = Path(path)
    return json.loads(request_path.read_text(encoding="utf-8"))


def _read_wave_duration(output_path: Path) -> float:
    with wave.open(str(output_path), "rb") as wav_file:
        frames = wav_file.getnframes()
        sample_rate = wav_file.getframerate()
    return float(frames / sample_rate) if sample_rate else 0.0


def main() -> int:
    args = _parse_args()
    payload = _read_request(args.request_file)
    project_root = Path(str(payload["project_root"])).resolve()
    if not project_root.exists():
        raise FileNotFoundError(f"ACE-Step project root does not exist: {project_root}")

    sys.path.insert(0, str(project_root))

    from loguru import logger
    import soundfile

    logger.remove()
    logger.add(sys.stderr, level="INFO")

    from acestep.handler import AceStepHandler
    from acestep.inference import GenerationConfig, GenerationParams, generate_music

    output_path = Path(str(payload["output_path"])).resolve()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    model_name = str(payload.get("model_name", "acestep-v15-turbo"))
    prompt = str(payload.get("prompt", "")).strip()
    if not prompt:
        raise ValueError("ACE-Step prompt must not be empty.")

    seed = payload.get("seed")
    duration_seconds = max(1, int(payload.get("duration_seconds", 8)))
    guidance_scale = float(payload.get("guidance_scale", 7.0))
    inference_steps = max(1, int(payload.get("inference_steps", 8)))
    bpm = payload.get("bpm")
    lyrics = str(payload.get("lyrics") or "").strip()

    handler = AceStepHandler()
    status_message, ok = handler.initialize_service(
        project_root=str(project_root),
        config_path=model_name,
        device="auto",
        use_flash_attention=False,
        compile_model=False,
        offload_to_cpu=False,
        offload_dit_to_cpu=False,
        use_mlx_dit=False,
    )
    if not ok:
        raise RuntimeError(status_message)

    params = GenerationParams(
        task_type="text2music",
        caption=prompt,
        lyrics=lyrics or "[Instrumental]",
        instrumental=not lyrics,
        vocal_language=str(payload.get("vocal_language") or "unknown"),
        bpm=int(bpm) if bpm is not None else None,
        duration=float(duration_seconds),
        guidance_scale=guidance_scale,
        inference_steps=inference_steps,
        seed=int(seed) if seed is not None else -1,
        thinking=False,
        use_cot_metas=False,
        use_cot_caption=False,
        use_cot_language=False,
        use_constrained_decoding=False,
    )
    config = GenerationConfig(
        batch_size=1,
        use_random_seed=seed is None,
        seeds=[int(seed)] if seed is not None else None,
        audio_format=str(payload.get("output_format", "wav")),
    )
    result = generate_music(
        handler,
        None,
        params,
        config,
        save_dir=str(output_path.parent),
    )
    if not result.success or not result.audios:
        raise RuntimeError(result.error or result.status_message or "ACE-Step generation failed.")

    generated = result.audios[0]
    generated_path = Path(str(generated["path"])).resolve()
    # ACE-Step saves 32-bit float WAV, which the Studio's ``wave`` reader rejects.
    samples, sample_rate = soundfile.read(str(generated_path))
    soundfile.write(str(output_path), samples, sample_rate, subtype="PCM_16")

    response = {
        "output_path": str(output_path),
        "sample_rate": sample_rate,
        "duration_seconds_generated": _read_wave_duration(output_path),
        "seed": generated.get("params", {}).get("seed", seed),
        "status_message": result.status_message,
        "metadata": {
            "model_name": model_name,
            "generated_path": str(generated_path),
        },
    }
    Path(args.response_file).write_text(
        json.dumps(response, ensure_ascii=False), encoding="utf-8"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
