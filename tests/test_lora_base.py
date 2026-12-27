"""A LoRA made for another base model is caught before any model is loaded."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from apps.api.routes import catalog
from core.models.lora_base import lora_base_model
from core.schemas import GenerationRequest
from generators.image.generator import ImageGenerator

_KOHYA = "lora_unet_down_blocks_1_attentions_0_transformer_blocks_0_attn2_to_k.lora_down.weight"
_PEFT = "unet.down_blocks.1.attentions.0.transformer_blocks.0.attn2.to_k.lora_A.weight"


def _write_lora(path: Path, tensors: dict[str, list[int]]) -> Path:
    header = json.dumps(
        {
            "__metadata__": {"format": "pt"},
            **{
                name: {"dtype": "F16", "shape": shape, "data_offsets": [0, 0]}
                for name, shape in tensors.items()
            },
        }
    ).encode()
    path.write_bytes(len(header).to_bytes(8, "little") + header)
    return path


@pytest.mark.parametrize(
    ("tensors", "expected"),
    [
        ({_KOHYA: [16, 768]}, "SD 1.5"),
        ({_KOHYA: [16, 768, 1, 1]}, "SD 1.5"),
        ({_PEFT: [16, 1024]}, "SD 2"),
        ({_PEFT: [16, 2048]}, "SDXL"),
        ({"lora_unet_double_blocks_0_img_attn_proj.lora_down.weight": [16, 3072]}, "FLUX"),
        ({"transformer.single_transformer_blocks.0.attn.to_k.lora_A.weight": [16, 3072]}, "FLUX"),
        ({_KOHYA: [16, 999]}, None),
        ({"something_else.weight": [4, 4]}, None),
    ],
)
def test_reads_the_base_model_from_the_header(tmp_path, tensors, expected) -> None:
    assert lora_base_model(_write_lora(tmp_path / "a.safetensors", tensors)) == expected


@pytest.mark.parametrize("content", [b"", b"stub", b"\xff" * 64, (4).to_bytes(8, "little") + b"[1]]"])
def test_an_unreadable_file_is_unknown_not_an_error(tmp_path, content) -> None:
    path = tmp_path / "a.safetensors"
    path.write_bytes(content)
    assert lora_base_model(path) is None
    assert lora_base_model(tmp_path / "missing.safetensors") is None
    assert lora_base_model(tmp_path) is None


class _Service:
    """Refuses to load: the check must run before a runtime is acquired."""

    def __init__(self, pipeline_class: str | None = None) -> None:
        self.manifest = SimpleNamespace(
            default_params={},
            public_model_id="noobai",
            pipeline_class=pipeline_class,
            runtime="diffusers",
        )

    def get_manifest(self, *_args, **_kwargs):
        return self.manifest

    def __getattr__(self, name: str):
        raise LookupError(f"runtime touched: {name}")


def _generate(tmp_path: Path, lora: Path, pipeline_class: str | None = None) -> None:
    ImageGenerator(_Service(pipeline_class), output_dir=tmp_path / "out").generate(
        GenerationRequest(
            media_type="image", prompt="a cat", model_id="noobai", params={"lora_path": str(lora)}
        )
    )


def test_generation_stops_with_a_short_reason(tmp_path) -> None:
    old = _write_lora(tmp_path / "old.safetensors", {_KOHYA: [16, 768]})
    with pytest.raises(ValueError, match="'old.safetensors' is made for SD 1.5.*needs SDXL"):
        _generate(tmp_path, old)
    xl = _write_lora(tmp_path / "xl.safetensors", {_KOHYA: [16, 2048]})
    with pytest.raises(ValueError, match="is made for SDXL.*needs FLUX"):
        _generate(tmp_path, xl, "FluxPipeline")


def test_an_unfit_lora_is_named_before_missing_peft(tmp_path, monkeypatch) -> None:
    # Installing PEFT would not make this LoRA fit, so say that first.
    monkeypatch.setitem(sys.modules, "peft", None)
    old = _write_lora(tmp_path / "old.safetensors", {_KOHYA: [16, 768]})
    with pytest.raises(ValueError, match="is made for SD 1.5"):
        _generate(tmp_path, old)
    xl = _write_lora(tmp_path / "xl.safetensors", {_KOHYA: [16, 2048]})
    with pytest.raises(RuntimeError, match="needs the PEFT package"):
        _generate(tmp_path, xl)


@pytest.mark.parametrize("shape", [[16, 2048], [16, 999]])
def test_matching_and_unknown_loras_go_on_to_the_model(tmp_path, shape) -> None:
    lora = _write_lora(tmp_path / "ok.safetensors", {_KOHYA: shape})
    with pytest.raises((LookupError, AttributeError)):
        _generate(tmp_path, lora)


def test_the_catalog_lists_the_base_model(tmp_path, monkeypatch) -> None:
    _write_lora(tmp_path / "old.safetensors", {_KOHYA: [16, 768]})
    (tmp_path / "other.pt").write_bytes(b"x")
    monkeypatch.setenv("LORA_ROOT", str(tmp_path))
    assert [item.base_model for item in catalog.list_loras().items] == ["SD 1.5", None]
