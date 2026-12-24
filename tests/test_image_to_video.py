"""I2V contract tests: fake diffusion, real local source decode and routing."""

from __future__ import annotations

from contextlib import nullcontext
import importlib.util
import json
from pathlib import Path
import sys
from types import ModuleType, SimpleNamespace

from PIL import Image
import pytest

from core.i2v_source import validate_image_to_video_source
from core.jobs.context import GenerationContext
from core.model_readiness import (
    _COGVIDEOX_I2V_COMPONENTS,
    cogvideox_i2v_readiness,
    _mps_supports_bfloat16,
    ModelReadiness,
)
from core.reference_capabilities import MissingReferenceAssetError, UnsupportedReferenceError
from core.schemas import GenerationRequest
from generators.video.generator import ImageToVideoGenerator


def _request(**changes):
    fields = {
        "media_type": "video",
        "task_type": "image-to-video",
        "model_id": "cogvideox-i2v",
        "prompt": "Let the grass move.",
        "source_asset_id": "asset_demo",
    }
    return GenerationRequest(**(fields | changes))


def _local_fixture(tmp_path):
    src = tmp_path / "gallery.png"
    Image.new("RGB", (32, 24), (20, 140, 35)).save(src)
    asset = SimpleNamespace(project_id="prj_demo", media_type="image", path=str(src))
    return src, SimpleNamespace(get=lambda asset_id: asset if asset_id == "asset_demo" else None)


@pytest.mark.parametrize(
    "asset_id", [None, "", "../escape", "https://example.org/image.png", "unknown"],
)
def test_rejects_missing_or_non_asset_source(tmp_path, asset_id):
    _, repo = _local_fixture(tmp_path)
    with pytest.raises(MissingReferenceAssetError):
        validate_image_to_video_source(_request(source_asset_id=asset_id), repo, "prj_demo")


def test_rejects_cross_project_and_raw_user_path(tmp_path):
    _, repo = _local_fixture(tmp_path)
    with pytest.raises(MissingReferenceAssetError, match="unavailable in this project"):
        validate_image_to_video_source(_request(), repo, "prj_other")
    with pytest.raises(UnsupportedReferenceError, match="fixed"):
        validate_image_to_video_source(_request(params={"image": "/tmp/raw.png"}), repo, "prj_demo")


def test_model_readiness_rejects_missing_and_t2v_weights(tmp_path):
    assert cogvideox_i2v_readiness(tmp_path).status == "missing_files"
    (tmp_path / "model_index.json").write_text(
        json.dumps({"_class_name": "CogVideoXPipeline", **_COGVIDEOX_I2V_COMPONENTS})
    )
    readiness = cogvideox_i2v_readiness(tmp_path)
    assert readiness.status == "invalid_configuration"
    assert "text-to-video weights cannot be used" in readiness.message


def _test_generator(tmp_path, monkeypatch, runtime):
    _, repo = _local_fixture(tmp_path)
    manifest = SimpleNamespace(
        id="cogvideox-i2v-local",
        public_model_id="cogvideox-i2v",
        runtime="learned",
        provider="local",
        display_name="CogVideoX I2V",
        default_params={},
        loader="learned",
    )

    def resolve(model_id, *, media_type, task_type):
        assert (model_id, media_type, task_type) == ("cogvideox-i2v", "video", "image-to-video")
        return manifest

    def acquire(model_id, *, media_type, task_type, **_):
        return nullcontext(SimpleNamespace(manifest=resolve(
            model_id, media_type=media_type, task_type=task_type,
        ), runtime=runtime))

    monkeypatch.setattr(
        "generators.video.generator.evaluate_manifest_readiness",
        lambda _: ModelReadiness("ready", "ok"),
    )
    monkeypatch.setattr("generators.video.generator.evaluate_video_output", lambda *a: {})
    monkeypatch.setattr("generators.video.generator.evaluate_video_semantics", lambda *a: {})
    service = SimpleNamespace(get_manifest=resolve, acquire_runtime=acquire)
    return ImageToVideoGenerator(service, repo, output_dir=tmp_path)


def test_generator_supplies_project_image_to_its_runtime(tmp_path, monkeypatch):
    def renderer(*, image, prompt, output_dir, **_):
        assert image.size == (720, 480)
        assert image.getpixel((0, 0)) == (20, 140, 35)
        assert prompt == "Let the grass move."
        out = output_dir / "test.mp4"
        out.write_bytes(b"mock MP4")
        return {"output_path": str(out), "output_format": "mp4"}

    generator = _test_generator(tmp_path, monkeypatch, {
        "runtime_adapter": "learned_image_to_video", "renderer": renderer,
    })
    result = generator.run(_request(), context=GenerationContext(
        is_cancelled=lambda: False, project_id="prj_demo",
    ))
    assert result.status == "succeeded"
    assert result.metadata["runtime_adapter"] == "learned_image_to_video"
    assert result.metadata["source_asset_id"] == "asset_demo"
    assert "image" not in result.metadata["params"]


def test_generator_rejects_storyboard_instead_of_falling_back(tmp_path, monkeypatch):
    generator = _test_generator(tmp_path, monkeypatch, {"runtime_adapter": "procedural_storyboard"})
    with pytest.raises(RuntimeError, match="no fallback"):
        generator.run(_request(), context=GenerationContext(
            is_cancelled=lambda: False, project_id="prj_demo",
        ))
    assert not list(tmp_path.glob("*.mp4"))


def _load_adapter():
    path = Path(__file__).resolve().parents[1] / "models/video/image-to-video-runtime/runtime.py"
    spec = importlib.util.spec_from_file_location("test_i2v_adapter", path)
    adapter = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(adapter)
    return adapter


@pytest.mark.parametrize("device", ["cuda", "mps"])
def test_adapter_uses_local_diffusers_i2v_pipeline_with_image(tmp_path, monkeypatch, device):
    adapter = _load_adapter()
    monkeypatch.setattr(adapter, "cogvideox_i2v_readiness", lambda _: ModelReadiness("ready", "ok"))
    image = Image.new("RGB", (720, 480), "lime")
    calls = {}

    class Pipeline:
        vae = SimpleNamespace(enable_tiling=lambda: None, enable_slicing=lambda: None)

        @classmethod
        def from_pretrained(cls, model_path, **kwargs):
            calls["setup"] = (model_path, kwargs)
            return cls()

        def enable_sequential_cpu_offload(self):
            calls["offload"] = True

        def to(self, target):
            calls["moved_to"] = target

        def __call__(self, **kwargs):
            calls["infer"] = kwargs
            return SimpleNamespace(frames=[[image, image]])

    torch = ModuleType("torch")
    torch.cuda = SimpleNamespace(
        is_available=lambda: device == "cuda", is_bf16_supported=lambda: device == "cuda",
    )
    torch.bfloat16 = "torch.bfloat16"
    diffusers = ModuleType("diffusers")
    diffusers.CogVideoXImageToVideoPipeline = Pipeline
    utils = ModuleType("diffusers.utils")
    utils.export_to_video = lambda frames, p, fps: Path(p).write_bytes(b"test MP4")
    monkeypatch.setitem(sys.modules, "torch", torch)
    monkeypatch.setitem(sys.modules, "diffusers", diffusers)
    monkeypatch.setitem(sys.modules, "diffusers.utils", utils)
    shared = adapter._load_shared_runtime()
    monkeypatch.setattr(adapter, "_load_shared_runtime", lambda: shared)
    monkeypatch.setattr(
        shared, "_use_query_chunked_attention_on_mps",
        lambda _: calls.setdefault("chunked", True),
    )
    loaded = adapter.load_runtime({"default_params": {
        "pipeline_path": str(tmp_path), "pipeline_id": "zai-org/CogVideoX-5b-I2V",
    }})
    result = loaded["renderer"](
        image=image, prompt="Move softly.", negative_prompt=None, seed=None, output_dir=tmp_path,
    )
    assert calls["setup"][1]["local_files_only"] is True
    assert calls["setup"][1]["use_safetensors"] is True
    assert calls["setup"][1]["torch_dtype"] == "torch.bfloat16"
    if device == "cuda":
        assert calls["offload"] and "moved_to" not in calls and "chunked" not in calls
    else:
        assert calls["moved_to"] == "mps" and calls["chunked"] and "offload" not in calls
    assert result["metadata"]["device"] == loaded["device"] == device
    assert calls["infer"]["image"] is image
    assert calls["infer"]["prompt"] == "Move softly."
    assert result["metadata"]["frame_count"] == 2
    assert Path(result["output_path"]).is_file()
    assert not list(tmp_path.glob(".*.partial.mp4"))


def test_adapter_refuses_unchunked_attention_on_mps():
    """Metal aborts the API process on unchunked attention, so loading must stop first."""
    pipeline = SimpleNamespace(to=lambda _: None, transformer=None)
    with pytest.raises(RuntimeError, match="not supported .* Apple Silicon"):
        _load_adapter()._place_on_mps(ModuleType("torch"), pipeline)


@pytest.mark.parametrize(
    ("available", "macos_14", "expected"),
    [(True, True, True), (True, False, False), (False, True, False)],
)
def test_mps_needs_macos_14_for_bfloat16(available, macos_14, expected):
    mps = SimpleNamespace(
        is_available=lambda: available,
        is_macos_or_newer=lambda major, minor: macos_14 and (major, minor) == (14, 0),
    )
    assert _mps_supports_bfloat16(SimpleNamespace(backends=SimpleNamespace(mps=mps))) is expected
    assert not _mps_supports_bfloat16(SimpleNamespace(backends=SimpleNamespace()))


def test_project_api_enqueues_i2v_and_preserves_gallery_lineage(tmp_path, monkeypatch):
    """Exercise HTTP→queue→runtime→MP4→Gallery with fake denoising, no GPU."""
    from time import monotonic, sleep

    from fastapi.testclient import TestClient

    from apps.api.main import create_app
    from bootstrap import create_application_services
    from core.assets import Asset

    service = create_application_services(
        db_path=tmp_path / "jobs.db", output_dir=tmp_path / "outputs" / "images",
    )
    source_path, _ = _local_fixture(tmp_path)
    monkeypatch.setattr(
        "core.jobs.service.evaluate_manifest_readiness",
        lambda _: ModelReadiness("missing_files", "Install the I2V weights first."),
    )
    monkeypatch.setattr(
        "generators.video.generator.evaluate_manifest_readiness",
        lambda _: ModelReadiness("ready", "ok"),
    )
    monkeypatch.setattr("generators.video.generator.evaluate_video_semantics", lambda *a: {})
    monkeypatch.setattr("generators.video.generator.enrich_quality_report", lambda *a: None)
    monkeypatch.setattr("generators.video.generator.evaluate_video_output", lambda *a: {})

    rendered = []

    def render(*, image, output_dir, **kwargs):
        rendered.append((image.getpixel((12, 12)), kwargs["prompt"]))
        target = output_dir / "test-preview.mp4"
        target.write_bytes(b"fake video encoder output")
        return {
            "output_path": str(target), "preview_paths": [str(target)], "output_format": "mp4",
        }

    loader = service.model_service.loader_registry.get("learned_video_loader")
    monkeypatch.setattr(loader, "load", lambda _: {
        "renderer": render, "runtime_adapter": "learned_image_to_video",
    })
    with TestClient(create_app(service)) as client:
        project_id = client.post("/projects", json={"name": "I2V test"}).json()["id"]
        service.asset_repository.create_or_update(Asset(
            id="asset_demo", job_id="mock-image", project_id=project_id, media_type="image",
            kind="output", title="Source", prompt="", model_id="test", path=str(source_path),
        ))
        payload = {
            "project_id": project_id, "source_asset_id": "asset_demo", "prompt": "Grass moves.",
        }
        blocked = client.post("/generate/image-to-video", json=payload)
        assert blocked.status_code == 422
        assert "Install the I2V weights first." in blocked.text
        assert not service.job_repository.list()
        monkeypatch.setattr(
            "core.jobs.service.evaluate_manifest_readiness",
            lambda _: ModelReadiness("ready", "ok"),
        )
        rejected = client.post("/generate/image-to-video", json={
            **payload, "model_id": "learned-video",
        })
        assert rejected.status_code == 422
        good = client.post("/generate/image-to-video", json=payload)
        assert good.status_code == 201, good.text
        job_id = good.json()["job_id"]
        deadline = monotonic() + 5
        assets = []
        while monotonic() < deadline:
            assets = service.asset_repository.get_by_job(job_id)
            if assets:
                break
            sleep(0.02)
        job = client.get(f"/jobs/{job_id}").json()
        assert job["status"] == "succeeded", job
        assert rendered == [((20, 140, 35), "Grass moves.")]
        assert len(assets) == 1
        assert assets[0].parent_asset_id == "asset_demo"
        assert assets[0].lineage == ["asset_demo"]
        snapshot = assets[0].metadata["request_snapshot"]
        assert snapshot["source_asset_id"] == "asset_demo"
        assert "pipeline_path" not in snapshot["params"]
