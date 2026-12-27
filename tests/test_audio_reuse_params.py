"""Song-model controls sent by the Web UI must not be forwarded to MusicGen.

`buildReusePayload` always sends `lyrics: ""` and `sound_effect: false` for audio,
so a cleared control overrides the source job's value.
"""

from __future__ import annotations

from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from apps.api.main import create_app
from bootstrap import create_application_services, create_default_model_service
from core.models.loader import TransformersMusicgenLoader
from core.schemas import GenerationRequest
from generators.audio.generator import AudioGenerator
from tests.test_musicgen_long_form import (
    _FakeAudioCraftModel,
    _runtime_for,
    _write_manifest_root,
)
from tests.test_musicgen_melody import _fake_musicgen_runtime

CLEARED_SONG_PARAMS = {"lyrics": "", "sound_effect": False}


def test_reuse_with_cleared_song_controls_reaches_musicgen_without_them(
    tmp_path: Path,
) -> None:
    services = create_application_services(
        db_path=tmp_path / "data" / "jobs.db", output_dir=tmp_path / "outputs" / "images"
    )
    client = TestClient(create_app(services, start_job_runner=False))
    runtimes = []

    def load(self, manifest):
        runtimes.append(_fake_musicgen_runtime(self, manifest))
        return runtimes[-1]

    with patch.object(TransformersMusicgenLoader, "load", load):
        created = client.post(
            "/generate/audio",
            json={
                "prompt": "slow piano",
                "model_id": "musicgen-small",
                "params": {"duration_seconds": 2},
            },
        )
        assert created.status_code == 201
        source = services.job_runner.run_once()
        assert source is not None and source.status == "succeeded"
        asset = services.asset_repository.get_primary_by_job(source.id)
        assert asset is not None

        reused = client.post(
            f"/gallery/{asset.id}/reuse",
            json={
                "action": "variation",
                "params": {"duration_seconds": 2, **CLEARED_SONG_PARAMS},
            },
        )
        assert reused.status_code == 201
        job = services.job_runner.run_once()

    assert job is not None and job.status == "succeeded"
    calls = [call for runtime in runtimes for call in runtime["model"].calls]
    assert len(calls) == 2
    assert not CLEARED_SONG_PARAMS.keys() & calls[-1].keys()


def test_long_form_musicgen_ignores_cleared_song_controls(tmp_path: Path) -> None:
    model = _FakeAudioCraftModel()
    service = create_default_model_service(_write_manifest_root(tmp_path))
    generator = AudioGenerator(service, output_dir=tmp_path / "audio")
    request = GenerationRequest(
        media_type="audio",
        prompt="evolving orchestral cue",
        model_id="musicgen-long-form",
        params={"duration_seconds": 31, **CLEARED_SONG_PARAMS},
    )

    with (
        patch(
            "core.models.loader.AudioCraftMusicgenLoader.load",
            new=lambda _loader, manifest: _runtime_for(manifest, model),
        ),
        patch(
            "generators.audio.generator.evaluate_audio_semantics",
            return_value={"status": "skipped"},
        ),
    ):
        generator.prepare(request)
        generator.generate(request)

    # AudioCraft's set_generation_params() rejects unknown keyword arguments.
    assert not CLEARED_SONG_PARAMS.keys() & model.params.keys()
