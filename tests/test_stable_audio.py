"""Stable Audio 3 runs in a separate interpreter; a fake package stands in for it."""

from __future__ import annotations

import json
from pathlib import Path
import secrets
import sys

import pytest

from core.model_readiness import evaluate_readiness
from core.models import ModelManifest, StableAudio3Loader, create_default_loader_registry
from core.models.cache import ModelRuntimeCache
from core.models.service import ModelService
from core.schemas import GenerationRequest
from generators.audio.generator import AudioGenerator

_FILES = (
    "model_config.json",
    "model.safetensors",
    "t5gemma-b-b-ul2/config.json",
    "t5gemma-b-b-ul2/model.safetensors",
    "t5gemma-b-b-ul2/tokenizer.json",
)

_FAKE_BRIDGE = '''
import json, os, sys, wave
from pathlib import Path
request = json.loads(Path(sys.argv[2]).read_text(encoding="utf-8"))
if "explode" in request["prompt"]:
    print("boom: out of memory"); sys.exit(1)
request["offline"] = os.environ["HF_HUB_OFFLINE"]
Path(__file__).with_name("last.json").write_text(json.dumps(request), encoding="utf-8")
with wave.open(request["output_path"], "wb") as out:
    out.setnchannels(2); out.setsampwidth(3); out.setframerate(44100)
    out.writeframes(b"\\x00\\x00\\x20\\x00\\x00\\xe0" * 44100 * request["duration_seconds"])
Path(sys.argv[4]).write_text(json.dumps({"seed": request["seed"]}), encoding="utf-8")
'''


@pytest.fixture
def root(tmp_path: Path) -> Path:
    root = tmp_path / "stable"
    for name in _FILES:
        path = root / "models" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"x")
    (root / "bridge.py").write_text(_FAKE_BRIDGE, encoding="utf-8")
    (root / "local-runtime.json").write_text(
        json.dumps({"python_executable": sys.executable}), encoding="utf-8"
    )
    return root


def _manifest(root: Path) -> ModelManifest:
    return ModelManifest(
        id="stable-local",
        public_id="stable-audio-3-medium",
        display_name="Stable Audio 3",
        media_type="audio",
        task_type="text-to-music",
        provider="local",
        runtime="stable-audio-3",
        local_path=str(root),
        loader="stable_audio_3_loader",
        default_params={"duration_seconds": 2, "inference_steps": 8},
        tags=["audio", "music", "full-length", "sound-effects"],
    )


@pytest.fixture
def generator(root: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> AudioGenerator:
    manifest = _manifest(root)

    class Resolver:
        def resolve(self, model_id, media_type, task_type=None):
            return manifest

    load = StableAudio3Loader.load
    monkeypatch.setattr(
        StableAudio3Loader,
        "load",
        lambda self, manifest: {
            **load(self, manifest),
            "bridge_script": str(root / "bridge.py"),
        },
    )
    service = ModelService(
        registry=None,
        resolver=Resolver(),
        loader_registry=create_default_loader_registry(),
        runtime_cache=ModelRuntimeCache(max_entries=1),
    )
    return AudioGenerator(service, output_dir=tmp_path / "out")


def _request(
    prompt: str = "warm piano", seed: int | None = 7, **params: object
) -> GenerationRequest:
    return GenerationRequest(
        media_type="audio", prompt=prompt, model_id="stable", seed=seed, params=params
    )


def test_sends_the_tempo_as_text_and_records_only_what_is_used(generator, root) -> None:
    metadata = generator.run(_request(bpm=90, guidance_scale=3.0, temperature=1.0)).metadata

    sent = json.loads((root / "last.json").read_text(encoding="utf-8"))
    assert sent["prompt"] == "90 BPM, warm piano"
    assert (sent["seed"], sent["inference_steps"], sent["offline"]) == (7, 8, "1")
    assert sent["model_dir"] == str(root / "models")
    assert (metadata["sampling_rate"], metadata["channels"]) == (44_100, 2)
    assert metadata["duration_seconds_generated"] == 2.0
    assert not {"temperature", "guidance_scale"} & metadata["params"].keys()


def test_a_sound_effect_gets_no_music_words_and_keeps_its_attack(generator, root) -> None:
    metadata = generator.run(
        _request("door slam", sound_effect=True, bpm=90, genre="jazz", mood="dark")
    ).metadata

    sent = json.loads((root / "last.json").read_text(encoding="utf-8"))
    assert sent["prompt"] == "TrackType: SFX, door slam"
    assert metadata["params"]["sound_effect"] is True
    assert (metadata["params"]["bpm"], metadata["params"]["genre"]) == (None, None)
    fades = metadata["audio_postprocess"]["steps"][1]
    assert (fades["fade_in_samples"], fades["fade_out_seconds"]) == (0, 0.05)


def test_sound_effects_need_a_model_that_can_make_them(generator) -> None:
    with pytest.raises(ValueError, match="must be a boolean"):
        generator.validate_request(_request(sound_effect="yes"))
    generator.model_service.get_manifest(None, media_type="audio").tags.remove("sound-effects")
    generator.validate_request(_request(sound_effect=False))
    with pytest.raises(ValueError, match="does not support sound effects"):
        generator.validate_request(_request(sound_effect=True))


@pytest.mark.parametrize("seed", [None, -1])
def test_an_unseeded_clip_records_the_seed_it_used(generator, monkeypatch, seed) -> None:
    # -1 means "draw one" to Stable Audio, so recording it would not reproduce the clip.
    monkeypatch.setattr(secrets, "randbelow", lambda _: 1234)
    assert generator.run(_request(seed=seed)).metadata["seed"] == 1234


def test_failure_reports_the_child_output(generator) -> None:
    with pytest.raises(RuntimeError, match=r"(?s)exit code 1.*boom: out of memory"):
        generator.run(_request("explode"))


def test_accepts_full_length_but_not_lyrics(generator) -> None:
    generator.validate_request(_request(duration_seconds=380))
    with pytest.raises(ValueError, match="between 2 and 380"):
        generator.validate_request(_request(duration_seconds=381))
    with pytest.raises(ValueError, match="does not support lyrics"):
        generator.validate_request(_request(lyrics="la"))


def test_readiness_names_missing_files_and_a_moved_interpreter(root) -> None:
    def readiness():
        return evaluate_readiness(runtime="stable-audio-3", local_path=str(root))

    assert readiness().is_ready
    (root / "models" / "model.safetensors").unlink()
    assert readiness().missing == ("model.safetensors",)
    with pytest.raises(FileNotFoundError, match=r"model\.safetensors"):
        StableAudio3Loader().load(_manifest(root))
    (root / "local-runtime.json").write_text('{"python_executable": "Z:/gone/python.exe"}')
    assert "local-runtime.json" in readiness().message
