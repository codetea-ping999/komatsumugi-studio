"""Regression tests for data and privacy defects found while reviewing rc.8."""

from __future__ import annotations

from pathlib import Path
import threading
from unittest.mock import patch

from fastapi.testclient import TestClient
import httpx
import pytest

from apps.api.main import create_app
from bootstrap import create_application_services
from core.models.audio_runtimes import build_voicevox_runtime
from core.projects import ProjectRepository


@pytest.fixture
def services(tmp_path):
    return create_application_services(
        db_path=tmp_path / "data/jobs.db", output_dir=tmp_path / "outputs/images"
    )


@pytest.fixture
def client(services):
    return TestClient(create_app(services, start_job_runner=False))


def _finished_asset(client, services):
    response = client.post(
        "/generate/video", json={"prompt": "a", "model_id": "storyboard-video"}
    )
    job_id = response.json()["job_id"]
    services.job_runner.run_once()
    asset = services.asset_repository.get_primary_by_job(job_id)
    assert asset is not None
    return job_id, asset


def test_failed_re_export_keeps_the_previous_file(client, services, tmp_path):
    _, asset = _finished_asset(client, services)
    repository = services.asset_repository
    target = tmp_path / "exports"
    repository.export_asset(asset.id, export_root=target, destination_name="clip.gif")
    before = (target / "clip.gif").read_bytes()
    names = sorted(path.name for path in target.iterdir())
    recorded = repository.get(asset.id).to_dict()

    def fail_midway(source, destination, **kwargs):
        Path(destination).write_bytes(Path(source).read_bytes()[:100])
        raise OSError("disk full")

    with patch("shutil.copyfile", fail_midway), pytest.raises(OSError, match="disk full"):
        repository.export_asset(
            asset.id, export_root=target, destination_name="clip.gif"
        )

    assert (target / "clip.gif").read_bytes() == before
    assert sorted(path.name for path in target.iterdir()) == names
    assert repository.get(asset.id).to_dict() == recorded


def test_re_export_replaces_the_file_even_from_a_read_only_source(
    client, services, tmp_path
):
    _, asset = _finished_asset(client, services)
    target = tmp_path / "exports"
    target.mkdir()
    (target / "clip.gif").write_bytes(b"old")
    source = Path(asset.path)
    source.chmod(0o444)

    services.asset_repository.export_asset(
        asset.id, export_root=target, destination_name="clip.gif"
    )

    assert (target / "clip.gif").read_bytes() == source.read_bytes()


@pytest.mark.parametrize("other_change", ["add", "rename"])
def test_concurrent_project_changes_are_all_kept(tmp_path, other_change):
    repository = ProjectRepository(tmp_path)
    project = repository.create("P")
    save = repository._save_project
    both_read = threading.Barrier(2)

    def save_after_both_have_read(changed):
        # Without a lock both threads get here holding the same old copy. With
        # one, the second cannot, and the barrier times out.
        try:
            both_read.wait(timeout=0.3)
        except threading.BrokenBarrierError:
            pass
        save(changed)

    repository._save_project = save_after_both_have_read
    changes = [lambda: repository.add_job(project.id, "job_1")]
    if other_change == "add":
        changes.append(lambda: repository.add_job(project.id, "job_2"))
    else:
        changes.append(lambda: repository.update(project.id, name="Renamed"))
    threads = [threading.Thread(target=change) for change in changes]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    stored = repository.get(project.id)
    if other_change == "add":
        assert sorted(stored.job_ids) == ["job_1", "job_2"]
    else:
        assert (stored.name, stored.job_ids) == ("Renamed", ["job_1"])


@pytest.mark.parametrize("route", ["project", "gallery"])
def test_moving_to_an_unknown_project_leaves_the_job_in_place(client, services, route):
    job_id, asset = _finished_asset(client, services)
    home = client.post("/projects", json={"name": "Home"}).json()["id"]
    assert client.post(f"/projects/{home}/jobs/{job_id}").status_code == 200

    if route == "project":
        response = client.post(f"/projects/missing/jobs/{job_id}")
    else:
        response = client.patch(
            f"/gallery/{asset.id}/project", json={"project_id": "missing"}
        )

    assert response.status_code == 404
    assert services.project_repository.get(home).job_ids == [job_id]
    assert services.job_repository.get(job_id).project_id == home
    assert services.asset_repository.get(asset.id).project_id == home


def test_moving_to_another_project_still_works(client, services):
    job_id, _ = _finished_asset(client, services)
    first, second = (
        client.post("/projects", json={"name": name}).json()["id"] for name in "AB"
    )
    client.post(f"/projects/{first}/jobs/{job_id}")
    assert client.post(f"/projects/{second}/jobs/{job_id}").status_code == 200

    assert services.project_repository.get(first).job_ids == []
    assert services.project_repository.get(second).job_ids == [job_id]


def test_outputs_serves_generated_folders_only(tmp_path):
    home = tmp_path / "home"
    services = create_application_services(
        db_path=tmp_path / "data/jobs.db", output_dir=home / "pictures"
    )
    client = TestClient(create_app(services, start_job_runner=False))
    for name in ("secret.txt", "private/key.txt", "pictures/a.png", "videos/a.mp4"):
        (home / name).parent.mkdir(parents=True, exist_ok=True)
        (home / name).write_text(name, encoding="utf-8")

    for hidden in (
        "secret.txt",
        "private/key.txt",
        "pictures/../secret.txt",
        "pictures/%2e%2e/secret.txt",
        "pictures/..%2fprivate/key.txt",
    ):
        assert client.get(f"/outputs/{hidden}").status_code == 404, hidden
    assert client.get("/outputs/pictures/a.png").text == "pictures/a.png"
    assert client.get("/outputs/videos/a.mp4").text == "videos/a.mp4"


def test_every_generated_file_stays_reachable(client, services, tmp_path):
    for media_type in ("video", "3d", "text"):
        body = {"prompt": "a gold donut"}
        response = client.post(f"/generate/{media_type}", json=body)
        assert response.status_code < 300, response.text
        services.job_runner.run_once()
    assets = services.asset_repository.list_all()
    assert {asset.media_type for asset in assets} == {"video", "3d", "text"}
    root = (tmp_path / "outputs").resolve()
    for asset in assets:
        for path in filter(None, (asset.path, asset.preview_path)):
            url = f"/outputs/{Path(path).resolve().relative_to(root).as_posix()}"
            assert client.get(url).status_code == 200, url


@pytest.mark.parametrize(
    ("endpoint", "uses_proxy"),
    [("http://127.0.0.1:50021", False), ("http://tts.example:50021", True)],
)
def test_local_voicevox_requests_ignore_the_proxy(monkeypatch, endpoint, uses_proxy):
    monkeypatch.setenv("ALLOW_REMOTE_AUDIO_ENDPOINTS", "true")
    seen: list[tuple[str, bool]] = []

    def fake(url, **kwargs):
        seen.append((url.rsplit("/", 1)[1], kwargs.get("trust_env", True)))
        if url.endswith("/synthesis"):
            raise httpx.ReadTimeout("stop here")
        body = [] if url.endswith("/speakers") else {}
        return httpx.Response(200, json=body, request=httpx.Request("GET", url))

    monkeypatch.setattr(httpx, "get", fake)
    monkeypatch.setattr(httpx, "post", fake)
    runtime = build_voicevox_runtime(endpoint)
    with pytest.raises(httpx.ReadTimeout):
        runtime["synthesize"]("こんにちは")

    assert seen == [
        ("speakers", uses_proxy),
        ("audio_query", uses_proxy),
        ("synthesis", uses_proxy),
    ]
