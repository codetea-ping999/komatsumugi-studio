"""One unreadable job row must not take down screens that show other work."""

from __future__ import annotations

import logging
from pathlib import Path
import sqlite3
import time

from fastapi.testclient import TestClient
import pytest

from apps.api.main import create_app


def _run_job(client: TestClient, project_id: str) -> str:
    job_id = client.post(
        "/generate/video",
        json={
            "prompt": "a lighthouse",
            "model_id": "storyboard-video",
            "project_id": project_id,
            "params": {"duration_seconds": 1},
        },
    ).json()["job_id"]
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        if client.get(f"/jobs/{job_id}").json()["status"] == "succeeded":
            return job_id
        time.sleep(0.05)
    raise AssertionError("job did not succeed in time")


@pytest.fixture
def world(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    db_path = tmp_path / "data" / "jobs.db"
    monkeypatch.setenv("API_ALLOWED_HOSTS", "testserver")
    monkeypatch.setenv("DB_PATH", str(db_path))
    monkeypatch.setenv("OUTPUT_DIR", str(tmp_path / "outputs"))
    for name in ("IMAGE", "AUDIO", "TEXT"):
        monkeypatch.setenv(f"OUTPUT_{name}_DIR", str(tmp_path / "outputs" / name))
    with TestClient(create_app(), raise_server_exceptions=False) as client:
        project_id = client.post("/projects", json={"name": "P"}).json()["id"]
        healthy, broken = _run_job(client, project_id), _run_job(client, project_id)
        for job_id in (healthy, broken):
            assert client.get(f"/gallery/job/{job_id}").status_code == 200
        with sqlite3.connect(db_path) as connection:
            connection.execute(
                "UPDATE jobs SET request_json = '{bad' WHERE id = ?", (broken,)
            )
        connection.close()
        yield client, project_id, healthy, broken


def test_lists_and_metrics_keep_showing_healthy_jobs(world, caplog) -> None:
    client, project_id, healthy, broken = world
    story_id = client.post("/stories", json={"title": "t", "premise": "p"}).json()["id"]

    with caplog.at_level(logging.WARNING):
        jobs = client.get("/jobs")
        client.get("/jobs")

    assert jobs.status_code == 200
    assert [job["id"] for job in jobs.json()] == [healthy]
    # The UI polls this route, so the same broken row is reported only once.
    assert sum(broken in record.getMessage() for record in caplog.records) == 1
    assert client.get("/metrics/summary").json()["total_jobs"] == 1
    assert client.get("/metrics/calibration").status_code == 200
    assert client.get(f"/stories/{story_id}").status_code == 200

    project_jobs = client.get(f"/projects/{project_id}/jobs")
    assert project_jobs.status_code == 200
    assert [job["id"] for job in project_jobs.json()["jobs"]] == [healthy]


def test_gallery_keeps_the_asset_of_an_unreadable_job(world) -> None:
    client, _project_id, healthy, broken = world

    for path in ("/gallery", "/gallery/browse"):
        response = client.get(path)
        assert response.status_code == 200
        body = response.json()
        items = body if isinstance(body, list) else body["items"]
        assert {item["job_id"] for item in items} == {healthy, broken}

    # The asset file and its own request snapshot are intact.
    detail = client.get(f"/gallery/job/{broken}")
    assert detail.status_code == 200
    assert detail.json()["request_snapshot"]["prompt"] == "a lighthouse"
    reuse = client.post(f"/gallery/{detail.json()['asset_id']}/reuse", json={})
    assert reuse.status_code in (200, 201)
