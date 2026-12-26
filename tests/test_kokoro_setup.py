"""Kokoro from the Studio screens: packages, pinned pickle weights, and its manifest."""

from __future__ import annotations

import hashlib
import json
from collections import namedtuple
from pathlib import Path

import pytest
from pydantic import ValidationError

from core import model_readiness
from core.model_download import ModelDownloadManager
from core.model_readiness import (
    STATUS_MISSING_DEPENDENCY,
    STATUS_READY,
    STATUS_UNSUPPORTED_PYTHON,
    evaluate_manifest_availability,
    evaluate_manifest_readiness,
    missing_runtime_setup,
    runtime_setup_command,
)
from core.models.loader import KokoroTtsLoader
from core.models.manifest import ModelManifest

ROOT = Path(__file__).resolve().parent.parent
MANIFEST_PATH = ROOT / "models" / "manifests" / "audio" / "kokoro-tts-local.json"
Version = namedtuple("Version", "major minor micro releaselevel serial")
FILES = {"config.json": b"{}", "kokoro-v1_0.pth": b"weights", "voices/jf_alpha.pt": b"voice"}


def _payload() -> dict:
    return json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))


def _python(monkeypatch, minor: int, *, installed: bool = True) -> None:
    monkeypatch.setattr(model_readiness.sys, "version_info", Version(3, minor, 0, "final", 0))
    monkeypatch.setattr(model_readiness, "_module_installed", lambda _name: installed)


def _manifest(tmp_path: Path) -> ModelManifest:
    """The shipped manifest, pointed at tiny stand-in files."""

    payload = _payload()
    payload["local_path"] = str(tmp_path / "models" / "kokoro-tts")
    payload["download"]["allow_patterns"] = list(FILES)
    payload["download"]["pickle_sha256"] = {
        name: hashlib.sha256(data).hexdigest()
        for name, data in FILES.items()
        if name != "config.json"
    }
    return ModelManifest.model_validate(payload)


def _write(folder: Path, files: dict[str, bytes]) -> None:
    for name, data in files.items():
        (folder / name).parent.mkdir(parents=True, exist_ok=True)
        (folder / name).write_bytes(data)


class _Finished:
    returncode = 0

    def poll(self) -> int:
        return 0


def _download(manifest: ModelManifest, files: dict[str, bytes]):
    def spawner(_spec, target: Path) -> _Finished:
        _write(target, files)
        return _Finished()

    manager = ModelDownloadManager(
        planner=lambda spec: spec.approx_size_bytes,
        spawner=spawner,  # type: ignore[arg-type]
        free_space=lambda _path: 10**15,
        poll_seconds=0.01,
    )
    job = manager.start(manifest, accepted_license="Apache 2.0")
    return manager.wait(job.id, timeout=10)


def test_shipped_manifest_is_listed_and_every_offered_voice_is_downloaded() -> None:
    manifest = ModelManifest.model_validate(_payload())
    assert manifest.enabled
    assert manifest.download is not None
    voices = manifest.default_params["voices"]
    assert manifest.default_params["voice"] in voices
    assert {f"voices/{voice}.pt" for voice in voices} < set(manifest.download.allow_patterns)


def test_files_alone_are_not_enough_without_the_packages(monkeypatch, tmp_path: Path) -> None:
    manifest = _manifest(tmp_path)
    _write(Path(manifest.local_path or ""), FILES)
    _python(monkeypatch, 12, installed=False)
    # Placing files is judged on the files alone; using the model is not.
    assert evaluate_manifest_readiness(manifest).status == STATUS_READY
    availability = evaluate_manifest_availability(manifest)
    assert availability.status == STATUS_MISSING_DEPENDENCY
    assert not availability.is_ready
    assert "requirements-kokoro.txt" in availability.message

    _python(monkeypatch, 12)
    assert evaluate_manifest_availability(manifest).status == STATUS_READY


def test_missing_files_are_reported_before_missing_packages(monkeypatch, tmp_path: Path) -> None:
    _python(monkeypatch, 12, installed=False)
    assert evaluate_manifest_availability(_manifest(tmp_path)).status == "missing_files"


def test_unsupported_python_is_reported_before_anything_else(monkeypatch, tmp_path: Path) -> None:
    _python(monkeypatch, 13)
    availability = evaluate_manifest_availability(_manifest(tmp_path))
    assert availability.status == STATUS_UNSUPPORTED_PYTHON
    assert "3.13" in availability.message


def test_default_voice_pack_is_required(tmp_path: Path) -> None:
    manifest = _manifest(tmp_path)
    files = {name: data for name, data in FILES.items() if not name.startswith("voices/")}
    _write(Path(manifest.local_path or ""), files)
    assert evaluate_manifest_readiness(manifest).missing == ("voices/jf_alpha.pt",)


def test_loader_refuses_before_loading_when_packages_are_missing(
    monkeypatch, tmp_path: Path
) -> None:
    manifest = _manifest(tmp_path)
    _write(Path(manifest.local_path or ""), FILES)
    _python(monkeypatch, 12, installed=False)
    with pytest.raises(RuntimeError, match="needs extra packages"):
        KokoroTtsLoader().load(manifest)


def test_other_runtimes_need_no_setup() -> None:
    assert missing_runtime_setup("diffusers") is None
    assert runtime_setup_command("diffusers") is None


def test_setup_command_quotes_paths_with_spaces(monkeypatch) -> None:
    monkeypatch.setattr(model_readiness.sys, "executable", "/my studio/venv/bin/python")
    monkeypatch.setattr(model_readiness, "_REPO_ROOT", Path("/my studio"))
    command = runtime_setup_command("kokoro") or ""
    assert '"/my studio/venv/bin/python" -m pip install -r "' in command
    assert (ROOT / "requirements-kokoro.txt").is_file()


def test_download_is_placed_but_not_available_until_packages_are_installed(
    monkeypatch, tmp_path: Path
) -> None:
    manifest = _manifest(tmp_path)
    _python(monkeypatch, 12, installed=False)
    job = _download(manifest, FILES)
    assert (job.status, job.is_available) == ("done", False)
    assert "needs extra packages" in job.message
    assert (Path(manifest.local_path or "") / "voices" / "jf_alpha.pt").is_file()


@pytest.mark.parametrize("name", ["kokoro-v1_0.pth", "voices/jf_alpha.pt"])
def test_a_changed_pickle_file_is_never_placed(tmp_path: Path, name: str) -> None:
    manifest = _manifest(tmp_path)
    job = _download(manifest, {**FILES, name: b"tampered"})
    assert job.status == "failed"
    assert "not the expected file" in job.message
    assert not Path(manifest.local_path or "").exists()


def _with_download(**changes: object) -> dict:
    payload = _payload()
    payload["download"].update(changes)
    return payload


def test_pickle_files_need_exact_names_hashes_and_a_weights_only_runtime() -> None:
    hashes = _payload()["download"]["pickle_sha256"]
    names = _payload()["download"]["allow_patterns"]
    refused = [
        _with_download(pickle_sha256={}),
        _with_download(allow_patterns=[*names, "*"]),
        _with_download(allow_patterns=[*names, "voices/other.pt"]),
        _with_download(pickle_sha256={**hashes, "voices/other.pt": "a" * 64}),
        _with_download(pickle_sha256={**hashes, "kokoro-v1_0.pth": "496dba11"}),
        {**_payload(), "runtime": "transformers"},
    ]
    for payload in refused:
        with pytest.raises(ValidationError):
            ModelManifest.model_validate(payload)


def test_default_voice_falls_back_to_kokoro_when_voicevox_is_not_running(
    monkeypatch, tmp_path: Path
) -> None:
    from bootstrap.factories import create_default_model_service

    audio = tmp_path / "manifests" / "audio"
    audio.mkdir(parents=True)
    manifest = _manifest(tmp_path)
    (audio / "kokoro.json").write_text(manifest.model_dump_json(exclude_none=True))
    voicevox = json.loads((MANIFEST_PATH.parent / "voicevox-endpoint.json").read_text("utf-8"))
    voicevox["remote_ref"] = "http://127.0.0.1:9"  # nothing listens on the discard port
    (audio / "voicevox.json").write_text(json.dumps(voicevox))
    monkeypatch.delenv("VOICEVOX_BASE_URL", raising=False)
    _python(monkeypatch, 12)

    def chosen() -> str:
        service = create_default_model_service(tmp_path / "manifests")
        return service.get_manifest(None, "audio", "text-to-speech").public_model_id

    assert chosen() == "voicevox"
    _write(Path(manifest.local_path or ""), FILES)
    assert chosen() == "kokoro-tts"
