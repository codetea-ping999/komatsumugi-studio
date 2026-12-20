"""API tests for editing a real reference, with no GPU loads."""

from __future__ import annotations

import base64
from io import BytesIO
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from apps.api.main import create_app
from bootstrap import create_application_services
from core.assets import Asset
from tests.test_api_models import _DIFFUSERS_INDEX, _write_diffusers_pipeline, _write_manifest


def image_bytes() -> bytes:
    stream = BytesIO()
    metadata = Image.Exif()
    metadata[315] = 'Private fixture metadata'
    Image.new('RGB', (16, 12), '#3f8af7').save(stream, format='PNG', exif=metadata)
    return stream.getvalue()


@pytest.fixture
def edit_client(tmp_path):
    manifest_root = tmp_path / "manifests"
    for name in ("editor", "text-only", "missing-files"):
        local_path = tmp_path / name
        if name != "missing-files":
            _write_diffusers_pipeline(local_path, _DIFFUSERS_INDEX)
        manifest = {
            "id": name,
            "display_name": name,
            "media_type": "image",
            "task_type": "text-to-image",
            "provider": "local",
            "runtime": "diffusers",
            "loader": "diffusers_image_loader",
            "local_path": str(local_path),
        }
        if name != "text-only":
            manifest["reference_capability"] = {
                "supported_modes": ["img2img"],
                "supported_roles": ["character"],
                "min_strength": 0.0,
                "max_strength": 1.0,
            }
        _write_manifest(manifest_root / f"{name}.json", manifest)
    services = create_application_services(
        manifest_root=manifest_root,
        db_path=tmp_path / "data" / "jobs.db",
        output_dir=tmp_path / "outputs" / "images",
    )
    with TestClient(create_app(services, start_job_runner=False)) as client:
        yield client, services


def test_saved_edit_queues_true_reference_and_keeps_source(edit_client, tmp_path):
    client, services = edit_client
    source = tmp_path / "saved.png"
    original = image_bytes()
    source.write_bytes(original)
    services.asset_repository.create_or_update(
        Asset(
            id="saved-fixture",
            job_id="manual-fixture",
            project_id=None,
            media_type="image",
            kind="output",
            title="Reference",
            prompt="Original",
            model_id="editor",
            path=str(source),
        )
    )

    result = client.post("/generate/image/edit", json={
        "asset_id": "saved-fixture", "model_id": "editor", "prompt": " Change the sky. ",
    })
    assert result.status_code == 201, result.text
    job = client.get("/jobs/" + result.json()["job_id"]).json()
    assert job["request"]["model_id"] == "editor"
    assert job["request"]["prompt"] == "Change the sky."
    assert job["request"]["params"]["source_asset_id"] == "saved-fixture"
    assert job["request"]["params"]["image_edit"] is True
    assert job["request"]["references"] == [
        {"asset_id": "saved-fixture", "role": "character", "strength": 0.6, "preprocessing": "none"}
    ]
    assert source.read_bytes() == original
    assert services.asset_repository.get("saved-fixture").prompt == "Original"


def test_local_edit_copies_image_to_private_storage(edit_client):
    client, services = edit_client
    response = client.post("/generate/image/edit", json={
        "image_base64": base64.b64encode(image_bytes()).decode("ascii"),
        "model_id": "editor", "prompt": "Change the color.",
    })
    assert response.status_code == 201, response.text
    job = client.get("/jobs/" + response.json()["job_id"]).json()
    source_id = job["request"]["references"][0]["asset_id"]
    asset = services.asset_repository.get(source_id)
    assert asset is not None and asset.kind == "image-edit-source"
    path = Path(asset.path)
    assert not path.is_relative_to(services.output_dir.parent)
    with Image.open(path) as image:
        assert image.size == (16, 12)
        assert "exif" not in image.info
    assert client.get("/gallery?media_type=image").json() == []
    assert client.get("/gallery/stats").json()["total_items"] == 0


def test_unsupported_missing_or_invalid_sources_do_not_queue(edit_client):
    client, services = edit_client
    options = {m["id"]: m for m in client.get("/models?media_type=image").json()["models"]}
    assert options["editor"]["supports_image_edit"] and options["editor"]["is_available"]
    assert not options["text-only"]["supports_image_edit"]
    assert not options["missing-files"]["is_available"]
    png = base64.b64encode(image_bytes()).decode("ascii")
    cases = [
        (422, {"model_id": "text-only", "image_base64": png}),
        (422, {"model_id": "missing-files", "image_base64": png}),
        (422, {"model_id": "editor", "image_base64": "invalid-base64!"}),
        (422, {"model_id": "editor", "image_base64": png, "asset_id": "double-source"}),
        (422, {"model_id": "editor", "asset_id": "../path"}),
        (404, {"model_id": "editor", "asset_id": "missing"}),
    ]
    for code, request in cases:
        response = client.post("/generate/image/edit", json={**request, "prompt": "Change the sky."})
        assert response.status_code == code, response.text
    assert services.job_repository.list() == []
    assert services.asset_repository.list_all() == []



def test_input_copy_is_refused_under_the_public_output_mount(edit_client):
    client, services = edit_client
    services.asset_repository.asset_dir = services.output_dir.parent / "test-state" / "assets"
    response = client.post("/generate/image/edit", json={
        "image_base64": base64.b64encode(image_bytes()).decode("ascii"),
        "model_id": "editor", "prompt": "Change the sky.",
    })
    assert response.status_code == 503, response.text
    assert services.job_repository.list() == []
    assert not (services.output_dir.parent / "test-state" / "image-edit-inputs").exists()
