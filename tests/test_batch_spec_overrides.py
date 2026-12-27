"""Batch specs stay valid and reproducible from creation through reload."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient
import pytest

from apps.api.main import create_app
from core.batches import BatchRepository

SPEC = {
    "name": "sweep",
    "media_type": "video",
    "model_id": "storyboard-video",
    "prompt": "a lighthouse",
    "params": {"duration_seconds": 1},
    "axes": [
        {
            "name": "tone",
            "values": [
                {"label": "calm", "patch": {"prompt_suffix": "calm"}},
                {"label": "tense", "patch": {"prompt_suffix": "tense"}},
            ],
        }
    ],
}


@pytest.fixture
def batch_dir(tmp_path: Path) -> Path:
    return tmp_path / "data" / "batches"


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("API_ALLOWED_HOSTS", "testserver")
    monkeypatch.setenv("DB_PATH", str(tmp_path / "data" / "jobs.db"))
    monkeypatch.setenv("OUTPUT_DIR", str(tmp_path / "outputs"))
    for name in ("IMAGE", "AUDIO", "TEXT"):
        monkeypatch.setenv(f"OUTPUT_{name}_DIR", str(tmp_path / "outputs" / name))
    with TestClient(create_app(), raise_server_exceptions=False) as test_client:
        yield test_client


@pytest.mark.parametrize(
    "overrides",
    [
        {"name": None},
        {"prompt": None},
        {"params": "not a mapping"},
        {"seed": "abc"},
        {"no_such_field": 1},
    ],
)
@pytest.mark.parametrize("source", ["spec", "template"])
def test_invalid_override_is_rejected_before_anything_is_saved(
    client: TestClient, batch_dir: Path, source: str, overrides: dict
) -> None:
    body = {"spec": SPEC} if source == "spec" else {"template": "logline-candidates"}

    response = client.post("/batches", json={**body, "overrides": overrides})

    assert response.status_code == 400
    assert list(batch_dir.glob("*.json")) == []
    assert client.get("/jobs").json() == []


def test_unreadable_batch_is_not_saved(client: TestClient, batch_dir: Path) -> None:
    # A lone surrogate is a valid Python string and survives json.dump(), but
    # the strict reader rejects it, so the saved file could never be loaded.
    raw = '{"spec": {"name": "x", "media_type": "text", "params": {"note": "\\ud800"}}}'

    response = client.post(
        "/batches", content=raw, headers={"Content-Type": "application/json"}
    )

    assert response.status_code in (400, 422)
    assert list(batch_dir.glob("*.json")) == []
    assert client.get("/jobs").json() == []


def test_valid_override_applies_and_batch_can_be_reloaded(
    client: TestClient, batch_dir: Path
) -> None:
    response = client.post(
        "/batches", json={"spec": SPEC, "overrides": {"name": "renamed", "seed": 7}}
    )

    assert response.status_code == 201
    record = BatchRepository(batch_dir).get(response.json()["id"])
    assert record is not None
    assert (record.spec.name, record.spec.seed) == ("renamed", 7)
    assert {item.request.seed for item in record.items} == {7}


def test_shared_policy_without_a_seed_draws_one_seed_for_every_item(
    client: TestClient, batch_dir: Path
) -> None:
    batch_ids = [
        client.post("/batches", json={"spec": SPEC}).json()["id"] for _ in range(2)
    ]

    drawn = set()
    for batch_id in batch_ids:
        record = BatchRepository(batch_dir).get(batch_id)
        assert record is not None
        assert record.spec.seed is not None
        assert {item.request.seed for item in record.items} == {record.spec.seed}
        drawn.add(record.spec.seed)
    assert len(drawn) == 2


def test_explicit_zero_seed_is_kept(client: TestClient, batch_dir: Path) -> None:
    batch_id = client.post("/batches", json={"spec": {**SPEC, "seed": 0}}).json()["id"]

    record = BatchRepository(batch_dir).get(batch_id)

    assert record is not None
    assert {item.request.seed for item in record.items} == {0}
