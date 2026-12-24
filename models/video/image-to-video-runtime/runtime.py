"""Offline CogVideoX-5B first-frame conditioning for CUDA and Apple Silicon (MPS)."""

from __future__ import annotations

import importlib.util
from pathlib import Path
from types import ModuleType
from typing import Any
from uuid import uuid4

from core.model_readiness import cogvideox_i2v_readiness, resolve_repo_path

_SHARED_RUNTIME = Path(__file__).resolve().parents[1] / "learned-runtime" / "runtime.py"


def load_runtime(manifest: dict[str, Any]) -> dict[str, Any]:
    defaults = manifest["default_params"]
    model_path = resolve_repo_path(defaults["pipeline_path"])
    readiness = cogvideox_i2v_readiness(model_path)
    if not readiness.is_ready:
        raise RuntimeError(readiness.message)

    import torch
    from diffusers import CogVideoXImageToVideoPipeline
    from diffusers.utils import export_to_video

    device = "cuda" if torch.cuda.is_available() else "mps"
    # The 5B weights were trained in bfloat16; readiness only accepts an MPS
    # runtime that supports it.
    dtype = (
        torch.bfloat16
        if device == "mps" or torch.cuda.is_bf16_supported()
        else torch.float16
    )
    pipeline = CogVideoXImageToVideoPipeline.from_pretrained(
        str(model_path), torch_dtype=dtype, local_files_only=True, use_safetensors=True,
    )
    if device == "cuda":
        # Unlike unrestricted CUDA placement, this does not preload all weights
        # into VRAM on the 16 GB pilot device.
        pipeline.enable_sequential_cpu_offload()
    else:
        _place_on_mps(torch, pipeline)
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
                "device": device,
                "dtype": str(dtype).removeprefix("torch."),
                "frame_count": len(frames),
                "fps": 8,
            },
        }

    return {
        "runtime_adapter": "learned_image_to_video",
        "renderer": renderer,
        "pipeline": pipeline,
        "device": device,
        "dtype": str(dtype).removeprefix("torch."),
    }


def _place_on_mps(torch: Any, pipeline: Any) -> None:
    """Move the pipeline to Apple Silicon with the same guards as CogVideoX-2B.

    There is deliberately no CPU retry: a 5B video on CPU would hold the job
    queue for hours, so an MPS failure is reported as a failed job instead.
    """

    shared = _load_shared_runtime()
    shared._cast_module_float64_buffers_to_float32(torch, pipeline)
    pipeline.to("mps")
    shared._cast_scheduler_float64_to_float32(torch, pipeline)
    if not shared._use_query_chunked_attention_on_mps(pipeline):
        # Unchunked attention at this size makes Metal abort the whole API
        # process, which no exception handler can catch.
        raise RuntimeError(
            "This Diffusers version is not supported for image-to-video on Apple Silicon."
        )


def _load_shared_runtime() -> ModuleType:
    """Reuse the MPS workarounds kept in the bundled CogVideoX-2B adapter."""

    spec = importlib.util.spec_from_file_location("_cogvideox_shared_runtime", _SHARED_RUNTIME)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"The CogVideoX adapter is missing: {_SHARED_RUNTIME}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


__all__ = ["load_runtime"]
