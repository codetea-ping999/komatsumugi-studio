"""Retro sound effects: synthesis and the API/gallery flow."""

from __future__ import annotations

from pathlib import Path
import wave

from fastapi.testclient import TestClient
import numpy as np
import pytest

from apps.api.main import create_app
from bootstrap import create_application_services
from generators.audio.sound_effects import SAMPLE_RATE, SOUND_EFFECTS, synthesize_sound_effect


@pytest.fixture
def studio(tmp_path: Path):
    services = create_application_services(
        db_path=tmp_path / "jobs.db", output_dir=tmp_path / "outputs" / "images"
    )
    return services, TestClient(create_app(services, start_job_runner=False))


@pytest.mark.parametrize("effect", SOUND_EFFECTS)
def test_every_effect_is_short_audible_and_click_free(effect: str) -> None:
    for seed in range(25):
        samples = synthesize_sound_effect(effect, seed)
        assert samples.dtype == np.float32
        assert np.isfinite(samples).all()
        assert 0.05 < samples.size / SAMPLE_RATE < 1.5
        assert np.abs(samples).max() == pytest.approx(10 ** (-3 / 20), abs=1e-3)
        assert abs(samples[0]) < 0.05
        assert abs(samples[-1]) < 0.01


def test_seed_repeats_a_take_and_changes_it() -> None:
    first = synthesize_sound_effect("coin", 7)
    assert np.array_equal(first, synthesize_sound_effect("coin", 7))
    for other in (synthesize_sound_effect("coin", 8), synthesize_sound_effect("coin", -7)):
        assert not np.array_equal(first, other)


def test_effects_move_in_the_direction_their_name_promises() -> None:
    def pitch(samples: np.ndarray) -> float:
        return np.count_nonzero(np.diff(np.signbit(samples))) / samples.size

    for seed in range(10):
        jump = synthesize_sound_effect("jump", seed)
        laser = synthesize_sound_effect("laser", seed)
        assert pitch(jump[jump.size // 2 :]) > pitch(jump[: jump.size // 2])
        assert pitch(laser[laser.size // 2 :]) < pitch(laser[: laser.size // 2])


def test_job_runs_end_to_end_and_can_be_reused(studio) -> None:
    services, client = studio
    models = client.get("/models?media_type=audio").json()["models"]
    model = next(item for item in models if item["id"] == "retro-sound-effects")
    assert model["is_available"]
    assert model["task_type"] == "text-to-sound-effect"

    created = client.post(
        "/generate/sound-effect", json={"prompt": "ジャンプ", "params": {"effect": "jump"}}
    )
    assert created.status_code == 201, created.text
    job = services.job_runner.run_once()
    assert job is not None and job.result is not None
    assert job.status == "succeeded", job.error_message
    output = Path(job.result.outputs[0])
    assert output.parent.name == "audio"
    with wave.open(str(output), "rb") as wav_file:
        assert (wav_file.getnchannels(), wav_file.getframerate()) == (1, SAMPLE_RATE)
        written = wav_file.readframes(wav_file.getnframes())
    # The seed picked for the caller is recorded and remakes the same file.
    seed = job.result.metadata["seed"]
    remade = (synthesize_sound_effect("jump", seed) * 32_767).astype("<i2").tobytes()
    assert written == remade

    asset = client.get("/gallery?media_type=audio").json()[0]
    assert client.get(f"/outputs/audio/{output.name}").status_code == 200
    rerun = client.post(f"/gallery/{asset['asset_id']}/reuse", json={"action": "rerun"})
    assert rerun.status_code == 201, rerun.text
    again = services.job_runner.run_once()
    assert again is not None and again.result is not None
    assert again.status == "succeeded", again.error_message
    assert again.result.metadata["effect"] == "jump"


@pytest.mark.parametrize(
    "body",
    [
        {"prompt": "x", "params": {"effect": "meow"}},
        {"prompt": "x", "params": {"effect": None}},
        {"prompt": "x", "params": {"effect": ["coin"]}},
        {"prompt": "x", "output_format": "mp3"},
    ],
)
def test_invalid_requests_are_rejected_before_queueing(studio, body) -> None:
    services, client = studio
    assert client.post("/generate/sound-effect", json=body).status_code == 422
    assert services.job_runner.run_once() is None


def test_music_and_speech_defaults_are_unchanged(studio) -> None:
    services, _ = studio
    registry = services.model_service.registry
    assert registry.get_default("audio").task_type == "text-to-music"
    assert registry.get_default("audio", "text-to-speech").public_model_id == "voicevox"
