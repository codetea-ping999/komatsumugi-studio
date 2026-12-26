"""Regression evidence for issue #509 tag operations (synthetic assets only)."""
from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

from apps.api.main import create_app
from bootstrap import create_application_services
from core.jobs import JobRecord
from core.schemas import GenerationRequest, GenerationResult


@pytest.fixture
def gallery(tmp_path):
    services = create_application_services(
        db_path=tmp_path / "jobs.db", output_dir=tmp_path / "outputs"
    )
    assert services.asset_repository.asset_dir.is_relative_to(tmp_path)
    output = tmp_path / "outputs"
    output.mkdir(exist_ok=True)
    assets = []
    for i, tags in enumerate(
        [["A", "C"], ["B", "A"], ["unrelated"], ["B"], ["character:K"]]
    ):
        path = output / f"synthetic-{i}.png"
        path.write_bytes(b"synthetic tag fixture")
        job_id = f"fixture_{i}"
        now = datetime.now(timezone.utc)
        job = JobRecord(
            id=job_id,
            media_type="image",
            status="succeeded",
            completion_state="done",
            request=GenerationRequest(media_type="image", model_id="sdxl", prompt="fixture"),
            result=GenerationResult(job_id=job_id, status="succeeded", outputs=[str(path)]),
            created_at=now,
            updated_at=now,
        )
        services.job_repository.create(job)
        asset = services.asset_repository.sync_job(job)[0]
        assets.append(asset.id)
        services.asset_repository.apply_tag_edits({asset.id: (tags, None)})
    client = TestClient(create_app(services, start_job_runner=False),
                        raise_server_exceptions=False)
    try:
        yield services, client, assets
    finally:
        client.close()


def snapshots(repo):
    return {p.name: p.read_bytes() for p in repo.asset_dir.glob("*.json")}


def tags(client, asset_id):
    result = client.get(f"/gallery/{asset_id}")
    assert result.status_code == 200
    return result.json()["tags"]


def test_merge_dry_run_deduplicates_and_updates_search_counts(gallery):
    services, client, assets = gallery
    before = snapshots(services.asset_repository)
    request = {"source_tags": [" A ", "B", "A"], "target_tag": " C "}
    preview = client.post("/gallery/tags/merge", json={**request, "dry_run": True})
    assert preview.status_code == 200
    assert preview.json()["affected_count"] == 3
    assert preview.json()["updated_count"] == 0
    assert set(preview.json()["affected_asset_ids"]) == {assets[0], assets[1], assets[3]}
    assert snapshots(services.asset_repository) == before
    result = client.post("/gallery/tags/merge", json=request)
    assert result.status_code == 200
    assert result.json()["updated_count"] == 3
    assert [tags(client, asset) for asset in assets] == [
        ["C"], ["C"], ["unrelated"], ["C"], ["character:K"]
    ]
    browse = client.get("/gallery/browse").json()
    assert browse["tag_counts"] == {"C": 3, "unrelated": 1, "character:K": 1}
    assert client.get("/gallery/browse", params={"tag": "A"}).json()["total"] == 0
    assert client.get("/gallery/browse", params={"tag": "C"}).json()["total"] == 3
    after = snapshots(services.asset_repository)
    assert client.post("/gallery/tags/merge", json=request).json()["affected_count"] == 0
    assert snapshots(services.asset_repository) == after


def test_delete_dry_run_updates_untagged_counts(gallery):
    services, client, assets = gallery
    before = snapshots(services.asset_repository)
    request = {"tags": [" A ", " B ", "A", "unknown"]}
    preview = client.post("/gallery/tags/delete", json={**request, "dry_run": True})
    assert preview.status_code == 200
    assert preview.json()["affected_count"] == 3
    assert preview.json()["updated_count"] == 0
    assert snapshots(services.asset_repository) == before
    result = client.post("/gallery/tags/delete", json=request)
    assert result.status_code == 200
    assert result.json()["updated_count"] == 3
    assert [tags(client, asset) for asset in assets] == [
        ["C"], [], ["unrelated"], [], ["character:K"]
    ]
    browse = client.get("/gallery/browse").json()
    assert browse["tag_counts"] == {"C": 1, "unrelated": 1, "character:K": 1}
    assert browse["untagged_count"] == 2
    assert client.get("/gallery/browse", params={"untagged": True}).json()["total"] == 2
    after = snapshots(services.asset_repository)
    assert client.post("/gallery/tags/delete", json=request).json()["affected_count"] == 0
    assert snapshots(services.asset_repository) == after


@pytest.mark.parametrize(
    "route,payload",
    [
        ("merge", {"source_tags": ["A", "character:K"], "target_tag": "C"}),
        ("rename", {"old_tag": "character:K", "new_tag": "C"}),
        ("delete", {"tags": [" "]}),
    ],
)
def test_invalid_operation_does_not_write(gallery, route, payload):
    services, client, _ = gallery
    before = snapshots(services.asset_repository)
    response = client.post(f"/gallery/tags/{route}", json=payload)
    assert response.status_code == 422
    assert snapshots(services.asset_repository) == before


def test_second_asset_write_failure_restores_entire_set(gallery, monkeypatch):
    services, client, _ = gallery
    repo = services.asset_repository
    before = snapshots(repo)
    original = repo._save_asset
    calls = 0

    def fail_second(asset):
        nonlocal calls
        calls += 1
        if calls == 2:
            raise OSError("injected fixture write failure")
        return original(asset)

    with monkeypatch.context() as patch:
        patch.setattr(repo, "_save_asset", fail_second)
        response = client.post(
            "/gallery/tags/merge", json={"source_tags": ["A", "B"], "target_tag": "C"}
        )
    assert response.status_code == 500
    assert calls == 2
    assert snapshots(repo) == before
    assert client.get("/gallery/browse").json()["tag_counts"] == {
        "A": 2, "B": 2, "C": 1, "unrelated": 1, "character:K": 1
    }
