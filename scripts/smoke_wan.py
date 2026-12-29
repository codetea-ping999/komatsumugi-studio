#!/usr/bin/env python3
"""Make one slow, calm clip with the local Wan 2.2 weights and report time and VRAM."""

from __future__ import annotations

from pathlib import Path
import sys
import time


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from bootstrap import create_default_model_service
from core.models import evaluate_manifest_readiness
from core.schemas import GenerationRequest
from generators.video import VideoGenerator


def main() -> int:
    model_service = create_default_model_service()
    manifest = model_service.get_manifest("wan2.2-ti2v-5b", "video")
    readiness = evaluate_manifest_readiness(manifest, repo_root=ROOT)
    if not readiness.is_ready:
        print(f"[SKIP] {manifest.display_name} is not ready: {readiness.message}")
        return 2

    import torch

    torch.cuda.reset_peak_memory_stats()
    started = time.monotonic()
    result = VideoGenerator(model_service, output_dir=ROOT / "outputs" / "videos").run(
        GenerationRequest(
            media_type="video",
            prompt=(
                "A calm sea at sunrise, gentle waves, soft light, "
                "one continuous shot, the camera stays almost still"
            ),
            negative_prompt="flicker, flashing, fast motion, camera shake, scene cut",
            model_id="wan2.2-ti2v-5b",
            seed=42,
            output_format="mp4",
        )
    )
    print(f"[OK] Wan 2.2 MP4 generated: {result.outputs[0]}")
    print(f"     frames: {result.metadata.get('frame_count')} at {result.metadata.get('fps')} fps")
    print(f"     time including model load: {time.monotonic() - started:.0f} s")
    print(f"     peak GPU memory: {torch.cuda.max_memory_allocated() / 1024**3:.1f} GiB")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
