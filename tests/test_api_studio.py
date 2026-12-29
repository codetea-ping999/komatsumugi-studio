"""The /studio routes: local only, nothing written before the user starts a copy."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import patch

import pytest

pytest.importorskip("fastapi")

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from apps.api.main import create_app  # noqa: E402
from bootstrap import create_application_services  # noqa: E402
from core.studio.layout import StudioManageError  # noqa: E402
from core.studio.transfer import ImportResult  # noqa: E402
from core.studio.update import Release  # noqa: E402
from tests.test_studio_transfer import add_work, make_studio, snapshot  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture
def app(tmp_path: Path) -> FastAPI:
    here = tmp_path / "here"
    return create_app(
        create_application_services(
            manifest_root=REPO_ROOT / "models" / "manifests",
            output_dir=here / "outputs" / "images",
            db_path=here / "data" / "jobs.db",
        ),
        start_job_runner=False,
    )


@pytest.fixture
def old(tmp_path: Path) -> Path:
    root = make_studio(tmp_path / "old", version="1.0.0", env="VOICEVOX_URL=http://x\n")
    add_work(root, "job_a")
    return root


def client(app: FastAPI, host: str = "127.0.0.1") -> TestClient:
    return TestClient(app, base_url="http://127.0.0.1:8000", client=(host, 50000))


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "/studio/info"),
        ("POST", "/studio/update-check"),
        ("POST", "/studio/pick-folder"),
        ("POST", "/studio/import/inspect"),
        ("POST", "/studio/import"),
        ("POST", "/studio/pack"),
        ("GET", "/studio/task"),
        ("POST", "/studio/task/cancel"),
    ],
)
def test_other_computers_are_refused(app: FastAPI, method: str, path: str) -> None:
    assert client(app, "192.168.1.5").request(method, path, json={}).status_code == 403


def test_another_website_is_refused(app: FastAPI) -> None:
    response = client(app).get("/studio/info", headers={"Origin": "https://evil.example"})
    assert response.status_code == 403


def test_info_and_update_check(app: FastAPI) -> None:
    info = client(app).get("/studio/info").json()
    assert info["update_command"].endswith("scripts/manage_studio.py update")

    release = Release(
        version="99.0.0", page_url="https://example.com", archive_url="", checksums_url=""
    )
    with patch("apps.api.routes.studio.latest_release", return_value=release):
        payload = client(app).post("/studio/update-check").json()
    assert (payload["latest"], payload["is_newer"]) == ("99.0.0", True)

    error = StudioManageError("update_unreachable", "offline", status_code=502)
    with patch("apps.api.routes.studio.latest_release", side_effect=error):
        response = client(app).post("/studio/update-check")
    assert response.status_code == 502
    assert response.json()["detail"]["code"] == "update_unreachable"


def test_import_shows_the_plan_first_and_then_adds_the_works(app: FastAPI, old: Path) -> None:
    api = client(app)
    before = snapshot(old)

    plan = api.post("/studio/import/inspect", json={"source_path": str(old)}).json()
    assert (plan["works"], plan["new_works"], plan["version"]) == (1, 1, "1.0.0")
    assert "http://x" not in str(plan)
    assert api.get("/gallery").json() == []

    started = api.post(
        "/studio/import", json={"source_path": str(old), "include_settings": False}
    )
    assert started.status_code == 202
    app.state.studio_tasks.wait(30)
    task = api.get("/studio/task").json()
    assert (task["status"], task["result"]["works_added"]) == ("done", 1)

    [item] = api.get("/gallery").json()
    assert api.get(f"/gallery/{item['asset_id']}/download").content == b"pixels of job_a"
    assert snapshot(old) == before


def test_import_names_the_models_as_the_plan_does(app: FastAPI, old: Path) -> None:
    result = ImportResult(models_added=["ssd-1b"], models_failed={"sdxl": "disk full"})
    with patch("apps.api.routes.studio.import_studio", return_value=result):
        client(app).post("/studio/import", json={"source_path": str(old), "include_models": True})
        app.state.studio_tasks.wait(30)
    task = client(app).get("/studio/task").json()
    assert task["result"]["models_added"] == ["SSD-1B Local"]
    assert task["result"]["models_failed"] == ["SDXL Local"]


def test_pack_then_import_elsewhere(app: FastAPI, old: Path, tmp_path: Path) -> None:
    api = client(app)
    api.post("/studio/import", json={"source_path": str(old), "include_settings": False})
    app.state.studio_tasks.wait(30)
    disk = tmp_path / "disk"
    disk.mkdir()

    assert api.post("/studio/pack", json={"destination_path": str(disk)}).status_code == 202
    task = app.state.studio_tasks.wait(30)

    assert task.status == "done"
    plan = api.post(
        "/studio/import/inspect", json={"source_path": task.result["folder"]}
    ).json()
    assert (plan["works"], plan["new_works"]) == (1, 0)


def test_failures_are_reported_with_a_code(app: FastAPI, tmp_path: Path) -> None:
    api = client(app)
    response = api.post("/studio/import/inspect", json={"source_path": str(tmp_path)})
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "not_a_studio"

    api.post("/studio/import", json={"source_path": str(tmp_path)})
    app.state.studio_tasks.wait(30)
    task = api.get("/studio/task").json()
    assert (task["status"], task["error_code"]) == ("failed", "not_a_studio")


def test_one_copy_at_a_time_and_cancel(app: FastAPI, old: Path) -> None:
    api = client(app)

    def until_cancelled(progress, cancelled):
        while not cancelled():
            pass
        raise StudioManageError("cancelled", "stopped")

    app.state.studio_tasks.start("pack", until_cancelled)
    try:
        response = api.post("/studio/import", json={"source_path": str(old)})
        assert response.status_code == 409
        assert response.json()["detail"]["code"] == "busy"
    finally:
        api.post("/studio/task/cancel")
    assert app.state.studio_tasks.wait(30).status == "cancelled"
