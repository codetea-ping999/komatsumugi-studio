"""Wan 2.2 adapter, run against a tiny randomly initialised Diffusers pipeline on CPU."""

from __future__ import annotations

import importlib.util
from pathlib import Path
from types import ModuleType
from typing import Any

import imageio.v3 as iio
import pytest

from core.jobs.context import GenerationCancelled
from core.model_readiness import (
    STATUS_INVALID_CONFIGURATION,
    STATUS_MISSING_FILES,
    evaluate_readiness,
)

ROOT = Path(__file__).resolve().parents[1]
RUNTIME_DIR = ROOT / "models" / "video" / "wan-runtime"


@pytest.fixture(scope="module")
def adapter() -> ModuleType:
    spec = importlib.util.spec_from_file_location("test_wan_runtime", RUNTIME_DIR / "runtime.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture(scope="module")
def pipeline_path(tmp_path_factory: pytest.TempPathFactory) -> Path:
    import torch
    from diffusers import (
        AutoencoderKLWan,
        UniPCMultistepScheduler,
        WanPipeline,
        WanTransformer3DModel,
    )
    from tokenizers import Tokenizer, models, pre_tokenizers
    from transformers import T5TokenizerFast, UMT5Config, UMT5EncoderModel

    torch.manual_seed(0)
    vocabulary = [("<pad>", 0.0), ("</s>", 0.0), ("<unk>", 0.0), ("▁sea", -1.0), ("▁", -2.0)]
    tokenizer = Tokenizer(models.Unigram(vocabulary, unk_id=2))
    tokenizer.pre_tokenizer = pre_tokenizers.Metaspace()
    path = tmp_path_factory.mktemp("wan")
    WanPipeline(
        tokenizer=T5TokenizerFast(tokenizer_object=tokenizer, extra_ids=0),
        text_encoder=UMT5EncoderModel(
            UMT5Config(vocab_size=32, d_model=16, d_kv=8, d_ff=16, num_layers=1, num_heads=2)
        ),
        # Same compression and patch layout as the TI2V-5B weights.
        vae=AutoencoderKLWan(
            base_dim=8,
            decoder_base_dim=8,
            z_dim=4,
            dim_mult=[1, 1, 1, 1],
            num_res_blocks=1,
            temperal_downsample=[False, True, True],
            in_channels=12,
            out_channels=12,
            patch_size=2,
            is_residual=True,
            scale_factor_spatial=16,
            scale_factor_temporal=4,
            latents_mean=[0.0] * 4,
            latents_std=[1.0] * 4,
        ),
        transformer=WanTransformer3DModel(
            num_attention_heads=2,
            attention_head_dim=12,
            in_channels=4,
            out_channels=4,
            text_dim=16,
            freq_dim=16,
            ffn_dim=16,
            num_layers=1,
        ),
        scheduler=UniPCMultistepScheduler(
            prediction_type="flow_prediction", use_flow_sigmas=True, flow_shift=5.0
        ),
        expand_timesteps=True,
    ).save_pretrained(path)
    return path


@pytest.fixture
def renderer(adapter: ModuleType, pipeline_path: Path, monkeypatch: pytest.MonkeyPatch) -> Any:
    import torch
    from diffusers import WanPipeline

    monkeypatch.setattr(torch.cuda, "is_available", lambda: True)
    monkeypatch.setattr(WanPipeline, "enable_model_cpu_offload", lambda self: None)
    runtime = adapter.load_runtime(
        {"default_params": {"pipeline_path": str(pipeline_path), "fps": 24}}
    )
    assert runtime["pipeline"].vae.use_tiling is True
    assert runtime["pipeline"].vae.dtype == torch.float32
    assert runtime["pipeline"].transformer.dtype == torch.bfloat16
    return runtime["renderer"]


def _request(output_dir: Path, **overrides: Any) -> dict[str, Any]:
    return {
        "prompt": "sea",
        "negative_prompt": None,
        "seed": 1,
        "output_dir": output_dir,
        "output_format": "mp4",
        "width": 64,
        "height": 32,
        "num_inference_steps": 2,
        "guidance_scale": 5.0,
        "duration_seconds": 0.4,
        # Studio-only values the pipeline must never receive.
        "camera_motion": "push-in",
        "pipeline_path": "ignored",
        **overrides,
    }


def test_the_requested_length_becomes_a_playable_mp4(renderer: Any, tmp_path: Path) -> None:
    result = renderer(**_request(tmp_path))

    frames = iio.imread(result["output_path"])
    assert result["metadata"]["frame_count"] == 9
    assert frames.shape == (9, 32, 64, 3)


def test_cancelling_stops_between_steps(renderer: Any, tmp_path: Path) -> None:
    calls = []

    def cancel() -> None:
        calls.append(1)
        raise GenerationCancelled("stop")

    with pytest.raises(GenerationCancelled):
        renderer(**_request(tmp_path, raise_if_cancelled=cancel))
    assert len(calls) == 1
    assert not list(tmp_path.iterdir())


@pytest.mark.parametrize(
    ("overrides", "message"),
    [
        ({"width": 720}, "multiple of 32"),
        ({"duration_seconds": 6}, "up to 121 frames"),
        ({"output_format": "gif"}, "mp4 output only"),
    ],
)
def test_unsupported_requests_are_refused(
    renderer: Any, tmp_path: Path, overrides: dict[str, Any], message: str
) -> None:
    with pytest.raises(ValueError, match=message):
        renderer(**_request(tmp_path, **overrides))


@pytest.mark.parametrize(
    ("num_frames", "seconds", "expected"),
    [(None, 5, 121), (None, 3, 73), (None, None, 49), (50, 5, 49), (1, None, 5)],
)
def test_frame_count(adapter: ModuleType, num_frames: Any, seconds: Any, expected: int) -> None:
    assert adapter._frame_count(num_frames, seconds, 24) == expected


def test_missing_weights_are_named(adapter: ModuleType, tmp_path: Path) -> None:
    with pytest.raises(FileNotFoundError, match="model_index.json"):
        adapter.load_runtime({"default_params": {"pipeline_path": str(tmp_path)}})


@pytest.mark.parametrize(
    ("cuda", "status"), [(False, STATUS_INVALID_CONFIGURATION), (True, STATUS_MISSING_FILES)]
)
def test_the_gpu_requirement_is_reported_before_missing_files(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, cuda: bool, status: str
) -> None:
    monkeypatch.setattr("core.model_readiness._cuda_available", lambda: cuda)
    readiness = evaluate_readiness(
        runtime="learned",
        local_path=str(RUNTIME_DIR),
        default_params={
            "entrypoint": "runtime.py",
            "requires_cuda": True,
            "pipeline_path": str(tmp_path),
        },
    )
    assert readiness.status == status
