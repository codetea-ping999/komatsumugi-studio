#!/usr/bin/env python3
"""Run one opt-in local CogVideoX-5B image-to-video smoke test."""

from __future__ import annotations

from pathlib import Path
import sys
from time import monotonic


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from bootstrap import create_default_model_service
from core.i2v_source import load_first_frame
from core.models import evaluate_manifest_readiness


def main(argv: list[str]) -> int:
    if len(argv) != 1 or not Path(argv[0]).is_file():
        print("Usage: make cogvideox-i2v-smoke IMAGE=path/to/image.png")
        return 1
    image = load_first_frame(Path(argv[0]))
    model_service = create_default_model_service()
    task = {"media_type": "video", "task_type": "image-to-video"}
    manifest = model_service.get_manifest("cogvideox-i2v", **task)
    readiness = evaluate_manifest_readiness(manifest, repo_root=ROOT)
    if not readiness.is_ready:
        print(f"[SKIP] {manifest.display_name} is not ready: {readiness.message}")
        return 2

    started = monotonic()
    with model_service.acquire_runtime("cogvideox-i2v", **task) as handle:
        result = handle.runtime["renderer"](
            image=image,
            prompt="Gentle natural motion, steady camera.",
            negative_prompt=None,
            seed=42,
            output_dir=ROOT / "outputs" / "videos",
        )
    print(f"[OK] Image-to-video MP4 generated: {result['output_path']}")
    print(f"     device: {result['metadata']['device']} ({result['metadata']['dtype']})")
    print(f"     elapsed: {monotonic() - started:.0f}s, including model load")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
