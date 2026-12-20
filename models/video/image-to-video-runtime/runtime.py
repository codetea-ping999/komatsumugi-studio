"""Offline CogVideoX-5B first-frame conditioning for CUDA."""

from __future__ import annotations

from pathlib import Path
from typing import Any
from uuid import uuid4

from core.model_readiness import cogvideox_i2v_readiness, resolve_repo_path


def load_runtime(manifest: dict[str, Any]) -> dict[str, Any]:
    defaults = manifest["default_params"]
    model_path = resolve_repo_path(defaults["pipeline_path"])
    readiness = cogvideox_i2v_readiness(model_path)
    if not readiness.is_ready:
        raise RuntimeError(readiness.message)

    import torch
    from diffusers import CogVideoXImageToVideoPipeline
    from diffusers.utils import export_to_video

    dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
    pipeline = CogVideoXImageToVideoPipeline.from_pretrained(
        str(model_path), torch_dtype=dtype, local_files_only=True, use_safetensors=True,
    )
    # Unlike unrestricted CUDA placement, this does not preload all weights
    # into VRAM on the 16 GB pilot device.
    pipeline.enable_sequential_cpu_offload()
    pipeline.vae.enable_tiling()
    pipeline.vae.enable_slicing()

    def renderer(
        *,
        image: Any,
        prompt: str,
        negative_prompt: str | None,
        seed: int | None,
        output_dir: Path,
        raise_if_cancelled: Any = None,
        **_: Any,
    ) -> dict[str, Any]:
        def on_step_end(_pipe, _step, _timestep, callback_kwargs):
            if raise_if_cancelled is not None:
                raise_if_cancelled()
            return callback_kwargs

        generator = None if seed is None else torch.Generator(device="cpu").manual_seed(seed)
        frames = pipeline(
            image=image,
            prompt=prompt,
            negative_prompt=negative_prompt,
            generator=generator,
            width=720,
            height=480,
            num_frames=49,
            num_inference_steps=20,
            guidance_scale=6.0,
            callback_on_step_end=on_step_end,
        ).frames[0]
        if raise_if_cancelled is not None:
            raise_if_cancelled()
        if len(frames) < 2:
            raise RuntimeError("CogVideoX image-to-video produced fewer than two frames.")
        output_dir.mkdir(parents=True, exist_ok=True)
        output_id = f"vid_{uuid4().hex}"
        target = output_dir / f"{output_id}.mp4"
        staging = output_dir / f".{output_id}.partial.mp4"
        try:
            export_to_video(frames, str(staging), fps=8)
            if not staging.is_file() or not staging.stat().st_size:
                raise RuntimeError("CogVideoX video encoder produced no MP4.")
            if raise_if_cancelled is not None:
                raise_if_cancelled()
            staging.replace(target)
        finally:
            staging.unlink(missing_ok=True)
        return {
            "output_id": output_id,
            "output_path": str(target),
            "preview_paths": [str(target)],
            "output_format": "mp4",
            "metadata": {
                "pipeline_id": defaults["pipeline_id"],
                "device": "cuda",
                "dtype": str(dtype).removeprefix("torch."),
                "frame_count": len(frames),
                "fps": 8,
            },
        }

    return {
        "runtime_adapter": "learned_image_to_video",
        "renderer": renderer,
        "pipeline": pipeline,
        "device": "cuda",
        "dtype": str(dtype).removeprefix("torch."),
    }


__all__ = ["load_runtime"]
