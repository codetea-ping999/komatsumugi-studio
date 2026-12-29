"""Local Wan 2.2 TI2V-5B adapter for the learned video runtime contract.

Text-to-video only, on an NVIDIA GPU. The weights are never downloaded here.
"""

from __future__ import annotations

import inspect
from pathlib import Path
import sys
from typing import Any
from uuid import uuid4


_REPO_ROOT = Path(__file__).resolve().parents[3]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from core.model_readiness import missing_diffusers_files, resolve_repo_path

# The VAE compresses 16x and the transformer patches 2x2, so other sizes would
# be silently rounded by Diffusers and the saved size would not match.
_SIZE_MULTIPLE = 32
# The model was trained on clips of up to 121 frames.
_MAX_FRAMES = 121

_PIPELINE_ARGUMENTS = (
    "prompt",
    "negative_prompt",
    "height",
    "width",
    "num_inference_steps",
    "guidance_scale",
)


def load_runtime(manifest: dict[str, Any]) -> dict[str, Any]:
    defaults = dict(manifest.get("default_params", {}))
    pipeline_value = defaults.get("pipeline_path")
    if not isinstance(pipeline_value, str) or not pipeline_value.strip():
        raise ValueError("default_params.pipeline_path is required for Wan 2.2.")
    pipeline_path = resolve_repo_path(pipeline_value, repo_root=_REPO_ROOT)
    missing = missing_diffusers_files(pipeline_path)
    if missing:
        raise FileNotFoundError(
            f"Wan 2.2 model files are missing under {pipeline_path}: " + ", ".join(missing)
        )

    try:
        import torch
        from diffusers import AutoencoderKLWan, WanPipeline
        from diffusers.utils import export_to_video
    except ModuleNotFoundError as exc:
        raise RuntimeError(
            "Wan 2.2 requires torch, diffusers, transformers, accelerate, and imageio-ffmpeg."
        ) from exc
    if not torch.cuda.is_available():
        raise RuntimeError("Wan 2.2 needs an NVIDIA GPU and a CUDA build of PyTorch.")

    # The model card keeps the VAE in float32; the rest runs in bfloat16.
    vae = AutoencoderKLWan.from_pretrained(
        str(pipeline_path), subfolder="vae", torch_dtype=torch.float32, local_files_only=True
    )
    pipeline = WanPipeline.from_pretrained(
        str(pipeline_path), vae=vae, torch_dtype=torch.bfloat16, local_files_only=True
    )
    # Decoding a whole clip at once runs out of memory even on 24 GB cards.
    pipeline.vae.enable_tiling()
    # Text encoder (11 GB) and transformer (10 GB) take turns on the GPU.
    pipeline.enable_model_cpu_offload()

    def renderer(**kwargs: Any) -> dict[str, Any]:
        output_format = str(kwargs.get("output_format") or "mp4").lower()
        if output_format != "mp4":
            raise ValueError("Wan 2.2 supports mp4 output only.")
        fps = int(kwargs.get("fps") or defaults.get("fps", 24))
        if fps < 1:
            raise ValueError("fps must be 1 or more.")
        arguments = {
            name: kwargs[name] for name in _PIPELINE_ARGUMENTS if kwargs.get(name) is not None
        }
        for name in ("width", "height"):
            arguments[name] = _checked_size(name, arguments.get(name, defaults.get(name)))
        arguments["num_frames"] = _frame_count(
            kwargs.get("num_frames"), kwargs.get("duration_seconds"), fps
        )
        if kwargs.get("seed") is not None:
            arguments["generator"] = torch.Generator(device="cpu").manual_seed(int(kwargs["seed"]))
        raise_if_cancelled = kwargs.get("raise_if_cancelled")
        if (
            raise_if_cancelled is not None
            and "callback_on_step_end" in inspect.signature(pipeline.__call__).parameters
        ):

            def on_step_end(_pipe: Any, _step: int, _timestep: Any, values: dict) -> dict:
                raise_if_cancelled()
                return values

            arguments["callback_on_step_end"] = on_step_end

        frames = pipeline(**arguments).frames[0]
        output_dir = Path(kwargs["output_dir"])
        output_dir.mkdir(parents=True, exist_ok=True)
        output_id = f"vid_{uuid4().hex}"
        output_path = output_dir / f"{output_id}.mp4"
        export_to_video(frames, str(output_path), fps=fps)
        return {
            "output_id": output_id,
            "output_path": str(output_path),
            "preview_paths": [str(output_path)],
            "output_format": "mp4",
            "metadata": {
                "pipeline_id": defaults.get("pipeline_id"),
                "pipeline_class": type(pipeline).__name__,
                "device": "cuda",
                "dtype": "bfloat16",
                "frame_count": len(frames),
                "fps": fps,
            },
        }

    return {
        "runtime_adapter": "learned_text_to_video",
        "pipeline": pipeline,
        "renderer": renderer,
        "device": "cuda",
        "dtype": "bfloat16",
    }


def _checked_size(name: str, value: Any) -> int:
    size = int(value)
    if size < _SIZE_MULTIPLE or size % _SIZE_MULTIPLE:
        raise ValueError(f"Wan 2.2 {name} must be a multiple of {_SIZE_MULTIPLE}: {size}")
    return size


def _frame_count(num_frames: Any, duration_seconds: Any, fps: int) -> int:
    """Frames to generate: an explicit count wins, otherwise the asked length.

    Wan makes 4n+1 frames, so the count is rounded to the nearest such number.
    """

    wanted = float(num_frames) if num_frames else float(duration_seconds or 2) * fps
    frames = max(1, round((wanted - 1) / 4)) * 4 + 1
    if frames > _MAX_FRAMES:
        raise ValueError(
            f"Wan 2.2 makes up to {_MAX_FRAMES} frames "
            f"({_MAX_FRAMES // fps} seconds at {fps} fps). Choose a shorter length."
        )
    return frames


__all__ = ["load_runtime"]
