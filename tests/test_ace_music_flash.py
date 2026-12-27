"""ACE Music V1 Flash runs in a separate interpreter; a fake package stands in for it."""

from __future__ import annotations

import json
from pathlib import Path
import subprocess
import secrets
import sys
import time
import wave

import numpy as np
import pytest

from core.jobs.context import GenerationCancelled
from core.model_readiness import evaluate_readiness
from core.models import AceMusicFlashLoader, ModelManifest, create_default_loader_registry
from core.models.cache import ModelRuntimeCache
from core.models.service import ModelService
from core.schemas import GenerationRequest
from generators.audio.external_process import read_pcm
from generators.audio.generator import AudioGenerator

_WEIGHTS = (
    "lm/model.safetensors",
    "lm/loop/weights.safetensors",
    "lm/tokenizer.json",
    "dit/weights.safetensors",
    "dit/tokenizer/tokenizer.json",
    "decoder/weights.safetensors",
)

# Like the real one, it starts a worker process and writes a 24-bit WAV.
_FAKE_GENERATE = '''
import argparse, json, os, subprocess, sys, time, wave
from pathlib import Path
parser = argparse.ArgumentParser()
names = "models backend lm-backend bits out caption lyrics duration seed"
for name in names.split():
    parser.add_argument("--" + name)
for name in ("staged", "whole-song", "abc"):
    parser.add_argument("--" + name, action="store_true")
args = vars(parser.parse_args())
record = Path(__file__).parent / "last.json"
if "hang" in args["caption"]:
    worker = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
    record.write_text(json.dumps({"worker": worker.pid}))
    time.sleep(60)
if "explode" in args["caption"]:
    print("boom: out of memory"); sys.exit(1)
record.write_text(json.dumps({**args, "offline": os.environ["HF_HUB_OFFLINE"]}), encoding="utf-8")
session = Path(args["out"]) / "abc"
session.mkdir(parents=True)
with wave.open(str(session / "music.wav"), "wb") as out:
    out.setnchannels(2); out.setsampwidth(3); out.setframerate(48000)
    out.writeframes(b"\\x00\\x00\\x20\\x00\\x00\\xe0" * int(48000 * float(args["duration"])))
'''


@pytest.fixture
def root(tmp_path: Path) -> Path:
    root = tmp_path / "flash"
    (root / "source" / "acemusic").mkdir(parents=True)
    (root / "source" / "acemusic" / "generate.py").write_text(_FAKE_GENERATE, encoding="utf-8")
    for name in _WEIGHTS:
        path = root / "weights" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"x")
    _write_config(
        root, python_executable=sys.executable, source_root="source", models_root="weights"
    )
    return root


def _write_config(root: Path, **config: object) -> None:
    (root / "local-runtime.json").write_text(json.dumps(config), encoding="utf-8")


def _manifest(root: Path) -> ModelManifest:
    return ModelManifest(
        id="flash-local",
        public_id="ace-music-v1-flash",
        display_name="Flash",
        media_type="audio",
        task_type="text-to-music",
        provider="local",
        runtime="ace-music-flash",
        local_path=str(root),
        loader="ace_music_flash_loader",
        default_params={"duration_seconds": 2},
        tags=["audio", "music", "song"],
    )


@pytest.fixture
def generator(root: Path, tmp_path: Path) -> AudioGenerator:
    manifest = _manifest(root)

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


def _request(prompt: str = "J-pop", **params: object) -> GenerationRequest:
    return GenerationRequest(
        media_type="audio", prompt=prompt, model_id="ace-music-v1-flash", seed=7, params=params
    )


def _last(root: Path) -> dict:
    return json.loads((root / "source" / "acemusic" / "last.json").read_text(encoding="utf-8"))


def test_sings_the_lyrics_and_never_uses_the_third_party_backend(generator, root) -> None:
    lyrics = "-[Verse]\n灯台まで走れ\n"
    result = generator.run(_request(lyrics=lyrics, bpm=128, temperature=1.0))

    sent = _last(root)
    assert sent["lyrics"] == lyrics.strip()
    assert "128" in sent["caption"] and "instrumental" not in sent["caption"]
    assert (sent["lm_backend"], sent["bits"]) == ("nanovllm", "16")
    assert (sent["offline"], sent["seed"]) == ("1", "7")
    metadata = result.metadata
    assert (metadata["sampling_rate"], metadata["channels"]) == (48_000, 2)
    assert metadata["duration_seconds_generated"] == 2.0
    assert metadata["params"]["lyrics"] == lyrics.strip()
    assert not {"temperature", "guidance_scale", "inference_steps"} & metadata["params"].keys()


def test_without_lyrics_it_asks_for_an_instrumental(generator, root) -> None:
    generator.run(_request("lo-fi piano"))
    assert _last(root)["caption"].endswith("lo-fi piano, instrumental")


@pytest.mark.parametrize("seed", [None, -1])
def test_an_unseeded_song_records_the_seed_it_used(generator, root, monkeypatch, seed) -> None:
    monkeypatch.setattr(secrets, "randbelow", lambda _: 1234)
    result = generator.run(_request().model_copy(update={"seed": seed}))
    assert result.metadata["seed"] == 1234
    assert _last(root)["seed"] == "1234"


def test_failure_reports_the_child_output(generator) -> None:
    with pytest.raises(RuntimeError, match=r"(?s)exit code 1.*boom: out of memory"):
        generator.run(_request("explode"))


def test_cancelling_also_stops_the_worker_that_holds_the_gpu(generator, root) -> None:
    record = root / "source" / "acemusic" / "last.json"
    with pytest.raises(GenerationCancelled):
        generator.run_with_control(
            _request("hang"),
            progress_callback=lambda *_: None,
            cancel_requested=lambda: record.is_file() and bool(record.read_text()),
        )
    worker = _last(root)["worker"]
    deadline = time.monotonic() + 10
    while _is_running(worker) and time.monotonic() < deadline:
        time.sleep(0.1)
    assert not _is_running(worker)


def _is_running(pid: int) -> bool:
    if sys.platform == "win32":
        listing = subprocess.run(
            ["tasklist", "/FI", f"PID eq {pid}", "/NH"], capture_output=True, check=False
        ).stdout
        return str(pid).encode() in listing
    state = subprocess.run(
        ["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True, check=False
    ).stdout.strip()
    # A container without an init process may leave the killed worker as a zombie.
    return bool(state) and not state.startswith("Z")


@pytest.mark.parametrize(
    ("params", "message"),
    [
        ({"duration_seconds": 181}, "between 2 and 180"),
        ({"lyrics": "あ" * 3_001}, "at most 3000"),
        ({"lyrics": ["a"]}, "must be text"),
    ],
)
def test_out_of_range_requests_are_rejected_before_loading(generator, params, message) -> None:
    with pytest.raises(ValueError, match=message):
        generator.validate_request(_request(**params))


def test_models_without_the_song_tag_reject_lyrics(generator, root) -> None:
    generator.model_service.get_manifest("x", media_type="audio").tags.remove("song")
    with pytest.raises(ValueError, match="does not support lyrics"):
        generator.validate_request(_request(lyrics="la"))


def test_readiness_names_missing_weights_and_a_moved_program(root) -> None:
    def readiness():
        return evaluate_readiness(runtime="ace-music-flash", local_path=str(root))

    assert readiness().is_ready
    (root / "weights" / "dit" / "weights.safetensors").unlink()
    assert readiness().missing == ("dit/weights.safetensors",)
    with pytest.raises(FileNotFoundError, match="dit/weights.safetensors"):
        AceMusicFlashLoader().load(_manifest(root))
    _write_config(root, python_executable="Z:/gone/python.exe")
    assert "local-runtime.json" in readiness().message


def test_reads_24_bit_samples_with_their_sign(tmp_path) -> None:
    path = tmp_path / "clip.wav"
    with wave.open(str(path), "wb") as out:
        out.setnchannels(2)
        out.setsampwidth(3)
        out.setframerate(48_000)
        out.writeframes(b"\x00\x00\x40\x00\x00\xc0")
    samples, _ = read_pcm(path, label="x")
    assert np.allclose(samples, [[0.5], [-0.5]])
