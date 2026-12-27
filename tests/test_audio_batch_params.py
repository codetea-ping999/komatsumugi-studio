"""Batch bookkeeping must not be forwarded to the MusicGen model."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import patch

from bootstrap import create_application_services
from core.batches import Axis, AxisValue, BatchSpec, Stage, expand_items
from core.models.loader import TransformersMusicgenLoader
from tests.test_musicgen_melody import _fake_musicgen_runtime


def test_batch_child_reaches_musicgen_without_bookkeeping_params(tmp_path: Path) -> None:
    services = create_application_services(
        db_path=tmp_path / "data" / "jobs.db", output_dir=tmp_path / "outputs" / "images"
    )
    spec = BatchSpec(
        name="moods",
        media_type="audio",
        model_id="musicgen-small",
        prompt="slow piano",
        params={"duration_seconds": 2},
        axes=[
            Axis(name="mood", values=[AxisValue(label="calm", patch={"prompt_suffix": "calm"})])
        ],
    )
    (item,) = expand_items(spec, stage=Stage(name="draft"), stage_index=0)
    runtimes = []

    def load(self, manifest):
        runtimes.append(_fake_musicgen_runtime(self, manifest))
        return runtimes[-1]

    with patch.object(TransformersMusicgenLoader, "load", load):
        generator = services.generator_registry.get("audio")
        generator.prepare(item.request)
        generator.generate(item.request)

    runtime = runtimes[-1]
    (call,) = runtime["model"].calls
    assert not {"axis_values", "batch_axis_labels", "batch_stage"} & call.keys()
    # The axis text itself still reaches the model, through the prompt.
    assert "calm" in runtime["processor"].calls[0]["text"][0]
