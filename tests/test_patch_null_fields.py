"""A PATCH with an explicit null must never leave an unreadable record."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient
import pytest

from apps.api.main import create_app


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("API_ALLOWED_HOSTS", "testserver")
    monkeypatch.setenv("DB_PATH", str(tmp_path / "data" / "jobs.db"))
    monkeypatch.setenv("OUTPUT_DIR", str(tmp_path / "outputs"))
    for name in ("IMAGE", "AUDIO", "TEXT"):
        monkeypatch.setenv(f"OUTPUT_{name}_DIR", str(tmp_path / "outputs" / name))
    with TestClient(create_app(), raise_server_exceptions=False) as test_client:
        yield test_client


@pytest.mark.parametrize("field", ["title", "premise", "language", "characters"])
def test_story_null_is_rejected_and_story_survives(client: TestClient, field: str) -> None:
    before = client.post("/stories", json={"title": "Keep me", "premise": "p"}).json()
    path = f"/stories/{before['id']}"

    assert client.patch(path, json={field: None}).status_code == 400

    after = client.get(path)
    assert after.status_code == 200
    assert after.json()["story"]["title"] == "Keep me"
    assert [item["id"] for item in client.get("/stories").json()["items"]] == [before["id"]]


def test_story_valid_patch_and_project_unassignment_still_work(client: TestClient) -> None:
    project_id = client.post("/projects", json={"name": "P"}).json()["id"]
    story_id = client.post(
        "/stories", json={"title": "Old", "premise": "p", "project_id": project_id}
    ).json()["id"]

    response = client.patch(
        f"/stories/{story_id}",
        json={"title": "New", "characters": ["A"], "project_id": None},
    )

    assert response.status_code == 200
    story = client.get(f"/stories/{story_id}").json()["story"]
    assert (story["title"], story["project_id"]) == ("New", None)


@pytest.mark.parametrize(
    "field",
    [
        "name",
        "summary",
        "prompt_fragment",
        "negative_fragment",
        "tokens",
        "attributes",
        "reference_asset_ids",
        "seed_policy",
        "palette",
        "tone_and_manner",
        "locked_fields",
    ],
)
def test_bible_null_is_rejected_and_entry_survives(client: TestClient, field: str) -> None:
    before = client.post(
        "/bible", json={"kind": "character", "name": "Aoi", "tokens": ["blue"]}
    ).json()
    path = f"/bible/{before['id']}"

    assert client.patch(path, json={field: None}).status_code == 400

    after = client.get(path)
    assert after.status_code == 200
    assert after.json() == before


def test_bible_nullable_fields_can_still_be_cleared(client: TestClient) -> None:
    project_id = client.post("/projects", json={"name": "P"}).json()["id"]
    entry_id = client.post(
        "/bible",
        json={
            "kind": "style",
            "name": "Ink",
            "project_id": project_id,
            "lora": {"path": "ink.safetensors"},
        },
    ).json()["id"]

    response = client.patch(f"/bible/{entry_id}", json={"lora": None, "project_id": None})

    assert response.status_code == 200
    entry = client.get(f"/bible/{entry_id}").json()
    assert (entry["lora"], entry["project_id"]) == (None, None)
