"""ACE-Step runs in a separate interpreter; these tests drive a real child process."""

from __future__ import annotations

import json
from pathlib import Path
import secrets
import sys
import time

import numpy as np
import pytest

from core.jobs.context import GenerationCancelled
from core.model_readiness import acestep_readiness, evaluate_readiness
from core.models import AceStepExternalLoader, ModelManifest, create_default_loader_registry
from core.models.service import ModelService
from core.models.cache import ModelRuntimeCache
from core.schemas import GenerationRequest
from generators.audio.acestep import run_acestep_bridge
from generators.audio.generator import AudioGenerator

_COMPONENTS = ("acestep-v15-turbo", "vae", "Qwen3-Embedding-0.6B", "acestep-5Hz-lm-1.7B")

_FAKE_BRIDGE = '''
import json, os, sys, time, wave
from pathlib import Path
request = json.loads(Path(sys.argv[2]).read_text(encoding="utf-8"))
print("loading", flush=True)
if request["prompt"].endswith("explode"):
    print("boom: out of memory"); sys.exit(3)
if request["prompt"].endswith("hang"):
    time.sleep(60)
with wave.open(request["output_path"], "wb") as out:
    out.setnchannels(2); out.setsampwidth(2); out.setframerate(48000)
    out.writeframes(b"\\x00\\x20\\x00\\xe0" * 48000 * request["duration_seconds"])
info = {"seed": request["seed"], "request": request, "offline": os.environ["HF_HUB_OFFLINE"],
        "pythonpath": os.environ.get("PYTHONPATH")}
Path(sys.argv[4]).write_text(json.dumps(info), encoding="utf-8")
'''


@pytest.fixture
def project(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.delenv("ACESTEP_PYTHON", raising=False)
    monkeypatch.delenv("ACESTEP_PYTHONPATH", raising=False)
    root = tmp_path / "ace-step"
    (root / "acestep").mkdir(parents=True)
    for component in _COMPONENTS:
        directory = root / "checkpoints" / component
        directory.mkdir(parents=True)
        (directory / "model.safetensors").write_bytes(b"x")
    _write_config(root, python_executable=sys.executable)
    return root


def _write_config(root: Path, **config: object) -> None:
    (root / "local-runtime.json").write_text(json.dumps(config), encoding="utf-8")


def _manifest(root: Path) -> ModelManifest:
    return ModelManifest(
        id="acestep-local",
        public_id="acestep-v15-turbo",
        display_name="ACE-Step",
        media_type="audio",
        task_type="text-to-music",
        provider="local",
        runtime="acestep-external",
        local_path=str(root),
        loader="acestep_external_loader",
        default_params={"duration_seconds": 2, "inference_steps": 8, "mood": "dreamy"},
    )


def _runtime(root: Path, tmp_path: Path) -> dict:
    bridge = tmp_path / "bridge.py"
    bridge.write_text(_FAKE_BRIDGE, encoding="utf-8")
    return {**AceStepExternalLoader().load(_manifest(root)), "bridge_script": str(bridge)}


@pytest.fixture
def generator(project: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> AudioGenerator:
    runtime = _runtime(project, tmp_path)
    monkeypatch.setattr(AceStepExternalLoader, "load", lambda self, manifest: runtime)
    manifest = _manifest(project)

    class Resolver:
        def resolve(self, model_id, media_type, task_type=None):
            return manifest

    service = ModelService(
        registry=None,
        resolver=Resolver(),
        loader_registry=create_default_loader_registry(),
        runtime_cache=ModelRuntimeCache(max_entries=1),
    )
    return AudioGenerator(service, output_dir=tmp_path / "out")


def _request(prompt: str = "lo-fi piano", **params: object) -> GenerationRequest:
    return GenerationRequest(
        media_type="audio", prompt=prompt, model_id="acestep-v15-turbo", seed=7, params=params
    )


def test_generates_a_stereo_clip_and_leaves_only_the_result(generator, tmp_path) -> None:
    # The Studio form always sends MusicGen's sampling knobs too.
    result = generator.run(_request(bpm=90, temperature=1.0, top_k=250))

    assert result.status == "succeeded"
    assert [str(path) for path in (tmp_path / "out").iterdir()] == result.outputs
    metadata = result.metadata
    assert (metadata["sampling_rate"], metadata["channels"]) == (48_000, 2)
    assert metadata["duration_seconds_generated"] == 2.0
    assert metadata["conditioning_prompt"] == "dreamy mood, lo-fi piano"
    assert metadata["params"]["bpm"] == 90
    assert "temperature" not in metadata["params"]


def test_child_process_is_offline_and_isolated_from_the_studio_path(
    project, tmp_path, monkeypatch
) -> None:
    monkeypatch.setenv("PYTHONPATH", "studio-packages")
    clip = run_acestep_bridge(
        _runtime(project, tmp_path),
        {"prompt": "x", "seed": None, "duration_seconds": 1},
        should_stop=lambda: False,
    )

    assert clip is not None
    samples, sampling_rate, info = clip
    assert samples.shape == (2, 48_000) and sampling_rate == 48_000
    assert np.allclose(samples[:, 0], [0.25, -0.25])
    assert info["offline"] == "1" and info["pythonpath"] is None


def test_failure_reports_the_child_output(generator) -> None:
    with pytest.raises(RuntimeError, match=r"(?s)exit code 3.*boom: out of memory"):
        generator.run(_request("explode"))


def test_cancelling_stops_the_child_and_keeps_the_runtime_usable(generator) -> None:
    calls = 0

    def cancel_after_start() -> bool:
        nonlocal calls
        calls += 1
        return calls > 4

    started = time.monotonic()
    with pytest.raises(GenerationCancelled):
        generator.run_with_control(
            _request("hang"),
            progress_callback=lambda *_: None,
            cancel_requested=cancel_after_start,
        )
    assert time.monotonic() - started < 20
    assert generator.run(_request()).status == "succeeded"


def test_timeout_stops_the_child(project, tmp_path) -> None:
    with pytest.raises(RuntimeError, match="did not finish"):
        run_acestep_bridge(
            _runtime(project, tmp_path),
            {"prompt": "hang", "seed": 1, "duration_seconds": 1},
            should_stop=lambda: False,
            timeout_seconds=0.5,
        )


def test_melody_reuse_is_rejected(generator) -> None:
    with pytest.raises(ValueError, match="melody"):
        generator.run(_request(reuse_action="melody", source_asset_id="a"))


def test_readiness_names_a_missing_checkpoint(project) -> None:
    ready = evaluate_readiness(runtime="acestep-external", local_path=str(project))
    assert ready.is_ready

    (project / "checkpoints" / "vae" / "model.safetensors").unlink()
    readiness = acestep_readiness(project)
    assert not readiness.is_ready and readiness.missing == ("checkpoints/vae",)
    with pytest.raises(FileNotFoundError, match="checkpoints/vae"):
        AceStepExternalLoader().load(_manifest(project))


@pytest.mark.parametrize(
    "config",
    [
        {"python_executable": "Z:/gone/python.exe"},
        {"python_executable": sys.executable, "pythonpath_entries": ["Z:/gone/site-packages"]},
    ],
)
def test_readiness_reports_a_moved_python_environment(project, config) -> None:
    # `/models` used to call this ready, and every job then failed.
    _write_config(project, **config)
    readiness = acestep_readiness(project)
    assert not readiness.is_ready and "local-runtime.json" in readiness.message


def test_environment_variables_override_the_config(project, monkeypatch) -> None:
    _write_config(project, python_executable="Z:/gone/python.exe")
    monkeypatch.setenv("ACESTEP_PYTHON", sys.executable)
    assert acestep_readiness(project).is_ready


@pytest.mark.parametrize("source", ["config", "environment"])
def test_relative_paths_survive_the_bridge_working_directory(
    project, tmp_path, monkeypatch, source
) -> None:
    # The bridge starts with the checkout as its working directory, so a path that
    # readiness found from the API's directory must reach it as an absolute one.
    api_dir = tmp_path / "api"
    (api_dir / "venv").mkdir(parents=True)
    (api_dir / "venv" / "python.exe").write_bytes(b"x")
    (api_dir / "site-packages").mkdir()
    monkeypatch.chdir(api_dir)
    if source == "config":
        _write_config(
            project,
            python_executable="venv/python.exe",
            pythonpath_entries=["site-packages"],
        )
    else:
        monkeypatch.setenv("ACESTEP_PYTHON", "venv/python.exe")
        monkeypatch.setenv("ACESTEP_PYTHONPATH", "site-packages")

    runtime = AceStepExternalLoader().load(_manifest(project))

    assert Path(runtime["python_executable"]) == api_dir / "venv" / "python.exe"
    assert [Path(entry) for entry in runtime["pythonpath_entries"]] == [api_dir / "site-packages"]


@pytest.mark.parametrize("seed", [None, -1])
def test_an_unseeded_song_records_the_seed_it_used(generator, monkeypatch, seed) -> None:
    monkeypatch.setattr(secrets, "randbelow", lambda _: 1234)
    result = generator.run(_request().model_copy(update={"seed": seed}))
    assert result.metadata["seed"] == 1234


def test_japanese_lyrics_reach_the_bridge(project, tmp_path) -> None:
    manifest = _manifest(project).model_copy(update={"tags": ["song"]})
    seen: dict = {}

    def fake(runtime_obj, payload, *, should_stop):
        seen.update(payload)
        return np.zeros((2, 48_000), dtype=np.float32), 48_000, {}

    from generators.audio import generator as module

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(module, "run_acestep_bridge", fake)

        class Resolver:
            def resolve(self, model_id, media_type, task_type=None):
                return manifest

        service = ModelService(
            registry=None,
            resolver=Resolver(),
            loader_registry=create_default_loader_registry(),
            runtime_cache=ModelRuntimeCache(max_entries=1),
        )
        AudioGenerator(service, output_dir=tmp_path / "out").run(_request(lyrics="灯台まで走れ"))

    assert (seen["lyrics"], seen["vocal_language"]) == ("灯台まで走れ", "ja")
