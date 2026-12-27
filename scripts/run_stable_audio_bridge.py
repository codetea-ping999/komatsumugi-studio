#!/usr/bin/env python3
"""Generate one clip with Stable Audio 3 Medium, inside its own interpreter."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
import time


def _use_plain_attention() -> None:
    """Match Flash Attention's results with PyTorch's own attention.

    Upstream asks for the ``flash-attn`` package, which has no official Windows
    build. Its own fallback lets padding take part in the softmax; mask it out
    instead, as ``flash-attn`` does by dropping padded positions.
    """

    from stable_audio_3.models import transformer
    from torch.nn import functional

    if transformer.flash_attn_func is not None:
        return
    # flex_attention needs a C++ toolchain to compile. The chunked fallback after
    # it computes the same windowed attention without one.
    transformer.flex_attention_available = False
    upstream = transformer.Attention.apply_attn

    def apply_attn(self, q, k, v, causal=None, padding_mask=None, **kwargs):
        if (
            padding_mask is None
            or causal
            or kwargs.get("flash_attn_sliding_window") is not None
            or self.num_heads != self.kv_heads
        ):
            return upstream(self, q, k, v, causal=causal, padding_mask=padding_mask, **kwargs)
        valid = padding_mask.bool()
        out = functional.scaled_dot_product_attention(
            q, k, v, attn_mask=valid[:, None, None, :]
        )
        return out * valid[:, None, :, None].to(out.dtype)

    transformer.Attention.apply_attn = apply_attn


def _load_model(model_dir: Path):
    """Load in half precision, one tensor at a time.

    ``StableAudioModel.from_pretrained`` downloads by name and holds two
    full-precision copies in RAM (about 18 GB).
    """

    from safetensors import safe_open
    from stable_audio_3.factory import create_diffusion_cond_from_config
    from stable_audio_3.loading_utils import remap_state_dict_keys
    from stable_audio_3.model import StableAudioModel
    import torch

    config = json.loads((model_dir / "model_config.json").read_text(encoding="utf-8"))
    for conditioner in config["model"]["conditioning"]["configs"]:
        if conditioner["type"] == "t5gemma":
            options = conditioner["config"]
            options.pop("repo_id", None)
            options["model_path"] = str(model_dir / options.pop("subfolder"))

    # Random starting weights take over a minute on the CPU and are all replaced
    # below; the check for missing names guarantees that.
    fill = torch.nn.init.kaiming_uniform_
    torch.nn.init.kaiming_uniform_ = lambda tensor, *args, **kwargs: tensor
    try:
        model = create_diffusion_cond_from_config(config)
    finally:
        torch.nn.init.kaiming_uniform_ = fill
    model.to("cuda", torch.float16)
    target = model.state_dict()
    with safe_open(str(model_dir / "model.safetensors"), framework="pt") as weights:
        names = remap_state_dict_keys({key: key for key in weights.keys()}, target)
        missing = sorted(set(target) - set(names))
        if missing:
            raise RuntimeError(f"Stable Audio 3 weights are incomplete: {missing[:5]}")
        with torch.no_grad():
            for name, source in names.items():
                if name in target:
                    target[name].copy_(weights.get_tensor(source))
    model.eval().requires_grad_(False)
    model.use_lora = False
    model.lora_names = []
    return StableAudioModel(model, config, "cuda", True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--request-file", required=True)
    parser.add_argument("--response-file", required=True)
    args = parser.parse_args()
    payload = json.loads(Path(args.request_file).read_text(encoding="utf-8"))

    import soundfile
    import torch

    if not torch.cuda.is_available():
        raise RuntimeError("Stable Audio 3 Medium needs an NVIDIA GPU.")
    _use_plain_attention()
    started = time.monotonic()
    model = _load_model(Path(payload["model_dir"]))
    loaded = time.monotonic()
    audio = model.generate(
        prompt=payload["prompt"],
        duration=payload["duration_seconds"],
        steps=payload["inference_steps"],
        # The upstream default silently shortens anything over 120 seconds.
        sample_size=model.model_config["sample_size"],
        seed=payload["seed"],
    )
    finished = time.monotonic()
    if not torch.isfinite(audio).all():
        raise RuntimeError("Stable Audio 3 returned invalid audio.")
    sample_rate = int(model.model.sample_rate)
    if audio.shape[-1] < int(payload["duration_seconds"] * sample_rate):
        raise RuntimeError("Stable Audio 3 returned a shorter clip than requested.")
    soundfile.write(
        payload["output_path"], audio[0].cpu().numpy().T, sample_rate, subtype="PCM_24"
    )
    Path(args.response_file).write_text(
        json.dumps(
            {
                "sample_rate": sample_rate,
                "seed": payload["seed"],
                "load_seconds": round(loaded - started, 1),
                "generate_seconds": round(finished - loaded, 1),
                "peak_vram_mb": round(torch.cuda.max_memory_allocated() / 1024**2),
            }
        ),
        encoding="utf-8",
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
