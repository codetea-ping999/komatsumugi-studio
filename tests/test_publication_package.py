from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image, PngImagePlugin

from apps.api.main import create_app
from bootstrap import create_application_services
from core.assets import Asset

ASSET_ID = "asset_" + "a" * 24
API = f"/gallery/{ASSET_ID}/publish-package"
APPROVED = dict(
    caption="First light\n#サンプル",
    confirms_general_audience=True,
    confirms_publication_rights=True,
)
SECRET_MARKER = "synthetic prompt and seed must not be copied"


@pytest.fixture
def studio(tmp_path):
    image_root = tmp_path / "outputs" / "images"
    image_root.mkdir(parents=True)
    source = image_root / "source.png"
    with Image.new("RGB", (6, 4), "#337799") as im:
        text = PngImagePlugin.PngInfo()
        text.add_text("parameters", SECRET_MARKER)
        exif = Image.Exif()
        exif[270] = SECRET_MARKER
        im.save(source, pnginfo=text, exif=exif)
    services = create_application_services(
        db_path=tmp_path / "data" / "jobs.db", output_dir=image_root
    )
    asset = Asset(
        id=ASSET_ID, job_id="job_test", project_id=None, media_type="image",
        kind="primary", title="Synthetic original", prompt=SECRET_MARKER,
        model_id="synthetic local", path=str(source),
    )
    services.asset_repository.create_or_update(asset)
    app = create_app(services, start_job_runner=False)
    with TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 3003)) as client:
        yield client, app, services, asset, source, tmp_path / "data" / "publication-prep"


def test_only_clean_pixels_and_user_caption_are_saved(studio):
    client, _, services, asset, source, private = studio
    original_bytes = source.read_bytes()
    response = client.post(API, json=APPROVED)
    assert response.status_code == 201
    package = Path(response.json()["package_directory"])
    assert package.parent == private
    assert {x.name for x in package.iterdir()} == {"image.png", "caption.txt"}
    assert (package / "caption.txt").read_bytes() == APPROVED["caption"].encode("utf-8")
    cleaned = package / "image.png"
    with Image.open(cleaned) as im, Image.open(source) as before:
        assert im.mode == "RGB" and im.size == (6, 4)
        assert im.tobytes() == before.tobytes()
        assert im.info == {}
        assert len(im.getexif()) == 0
    assert SECRET_MARKER.encode() not in cleaned.read_bytes()
    assert source.read_bytes() == original_bytes
    assert not services.asset_repository.get(asset.id).export_paths
    assert client.get(f"/outputs/{package.name}/image.png").status_code == 404
    again = client.post(API, json=APPROVED)
    assert again.status_code == 201 and again.json()["package_directory"] != str(package)


def test_confirmations_required_and_explicit_restrictions_fail_closed(studio):
    client, _, services, asset, _, private = studio
    unconfirmed = {**APPROVED, "confirms_publication_rights": False}
    assert client.post(API, json=unconfirmed).status_code == 422
    asset.tags = ["R-18"]
    services.asset_repository.create_or_update(asset)
    assert client.post(API, json=APPROVED).status_code == 403
    asset.tags = []
    asset.metadata["publication_allowed"] = False
    services.asset_repository.create_or_update(asset)
    assert client.post(API, json=APPROVED).status_code == 403
    assert not private.exists()


def test_remote_unknown_or_outside_assets_cannot_export(studio):
    client, app, services, asset, source, private = studio
    remote = TestClient(app, base_url="http://127.0.0.1", client=("192.0.2.1", 3003))
    try:
        assert remote.post(API, json=APPROVED).status_code == 403
    finally:
        remote.close()
    assert client.post(API, json=APPROVED, headers={"host": "other.example"}).status_code == 403
    asset.media_type = "video"
    services.asset_repository.create_or_update(asset)
    assert client.post(API, json=APPROVED).status_code == 415
    assert not private.exists()
    asset.media_type = "image"
    asset.path = str(source.parent.parent / "outside.png")
    Path(asset.path).write_bytes(source.read_bytes())
    services.asset_repository.create_or_update(asset)
    assert client.post(API, json=APPROVED).status_code == 404
    assert not private.exists()


def test_corrupt_image_or_failed_caption_never_leaves_half_package(studio, monkeypatch):
    client, _, _, _, source, private = studio
    original = source.read_bytes()
    source.write_bytes(b"bad synthetic PNG")
    assert client.post(API, json=APPROVED).status_code == 415
    assert list(private.iterdir()) == []
    source.write_bytes(original)
    real_open = Path.open

    def failing_open(self, *args, **kwargs):
        if self.name == "caption.txt":
            raise PermissionError("synthetic write error")
        return real_open(self, *args, **kwargs)

    monkeypatch.setattr(Path, "open", failing_open)
    assert client.post(API, json=APPROVED).status_code == 500
    assert list(private.iterdir()) == []
    assert source.read_bytes() == original


def test_archival_export_remains_unchanged(studio):
    client, _, _, _, source, private = studio
    archived = client.post(f"/gallery/{ASSET_ID}/export", json={"include_metadata": True})
    assert archived.status_code == 200
    response = archived.json()
    assert Path(response["export_path"]).read_bytes() == source.read_bytes()
    assert SECRET_MARKER in Path(response["metadata_path"]).read_text(encoding="utf-8")
    assert not private.exists()
