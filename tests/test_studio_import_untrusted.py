"""A folder from someone else must not reach files outside the outputs folder."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import pytest

pytest.importorskip("fastapi")

from fastapi.testclient import TestClient  # noqa: E402

from apps.api.main import create_app  # noqa: E402
from bootstrap import create_application_services  # noqa: E402
from core.assets import AssetRepository, _stable_asset_id  # noqa: E402
from core.batches.schemas import (  # noqa: E402
    BATCH_STATUS_QUEUED,
    BatchItem,
    BatchRecord,
    BatchSpec,
)
from core.schemas import GenerationRequest  # noqa: E402
from core.storage.repositories.job_repository import JobRepository  # noqa: E402
from core.studio import transfer  # noqa: E402
from core.studio.layout import StudioManageError, studio_layout  # noqa: E402
from core.studio.transfer import import_studio, plan_import  # noqa: E402
from tests.test_studio_transfer import NOW, add_work, make_studio  # noqa: E402

MANIFESTS = Path(__file__).resolve().parents[1] / "models" / "manifests"


@pytest.fixture
def old(tmp_path: Path) -> Path:
    root = make_studio(tmp_path / "old")
    add_work(root, "job_good")
    return root


@pytest.fixture
def new(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    root = make_studio(tmp_path / "new")
    monkeypatch.chdir(root)  # recorded paths are relative to the Studio folder
    return root


@pytest.fixture
def secret(tmp_path: Path) -> Path:
    path = tmp_path / "secret.txt"
    path.write_text("private")
    return path


def start(new: Path) -> TestClient:
    app = create_app(
        create_application_services(
            manifest_root=MANIFESTS,
            output_dir="outputs/images",
            db_path="data/jobs.db",
        ),
        start_job_runner=False,
    )
    return TestClient(app, base_url="http://127.0.0.1:8000", client=("127.0.0.1", 50000))


def edit(path: Path, **changes: object) -> None:
    path.write_text(json.dumps({**json.loads(path.read_text()), **changes}))


@pytest.mark.parametrize("form", ["absolute", "parent", "inside_then_out", "windows"])
@pytest.mark.parametrize("with_job", [True, False])
def test_records_pointing_outside_are_left_out(
    old: Path, new: Path, secret: Path, form: str, with_job: bool
) -> None:
    recorded = {
        "absolute": str(secret),
        "parent": "../secret.txt",
        "inside_then_out": "outputs/images/../../../secret.txt",
        "windows": "outputs\\images\\..\\..\\..\\secret.txt",
    }[form]
    asset_id = add_work(old, "job_bad", recorded=recorded)
    if with_job:
        # Startup makes the asset again from the job, so the job alone is enough.
        (old / "data" / "assets" / f"{asset_id}.json").unlink()
    else:
        with sqlite3.connect(old / "data" / "jobs.db") as db:
            db.execute("DELETE FROM jobs WHERE id = 'job_bad'")

    plan = plan_import(old, studio_layout(new), [])
    result = import_studio(old, studio_layout(new), [])

    with start(new) as api:
        listing = api.get("/gallery")
        assert listing.status_code == 200, listing.text
        items = listing.json()
        assert [item["job_id"] for item in items] == ["job_good"]
        assert api.get(f"/gallery/{asset_id}/download").status_code == 404
        assert api.post(f"/gallery/{asset_id}/export", json={}).status_code == 404
    assert not any(
        path.is_file() and path.read_bytes() == b"private" for path in new.rglob("*")
    )
    assert (plan.works, plan.unsafe_records, result.unsafe_records) == (1, 1, 1)


def test_links_do_not_bring_other_files(old: Path, new: Path, secret: Path) -> None:
    add_work(old, "job_link")
    linked = old / "outputs" / "images" / "job_link.png"
    linked.unlink()
    linked.symlink_to(secret)
    import_studio(old, studio_layout(new), [])
    assert not (new / "outputs" / "images" / "job_link.png").exists()

    images = old / "outputs" / "audio"
    images.symlink_to(secret.parent, target_is_directory=True)
    with pytest.raises(StudioManageError) as error:
        import_studio(old, studio_layout(new), [])
    assert error.value.code == "unsupported_layout"


def test_a_record_cannot_name_another_file_to_write(old: Path, new: Path) -> None:
    good = _stable_asset_id("job_good", "outputs/images/job_good.png")
    assets = old / "data" / "assets"
    record = json.loads((assets / f"{good}.json").read_text())
    renamed = f"asset_{'a' * 24}"
    (assets / f"{renamed}.json").write_text(json.dumps({**record, "id": "../../planted"}))
    folder = f"asset_{'b' * 24}"
    (assets / f"{folder}.json").write_text(
        json.dumps({**record, "id": folder, "media_type": "../../planted"})
    )
    projects = old / "data" / "projects"
    projects.mkdir(exist_ok=True)
    (projects / "p1.json").write_text(json.dumps({"id": "../../planted", "name": "x"}))
    (projects / "broken.json").write_text("{")

    result = import_studio(old, studio_layout(new), [])

    kept = {path.name for path in (new / "data").rglob("*.json")}
    assert kept == {f"{good}.json", "story_job_good.json"}
    assert AssetRepository(new / "data" / "assets").get(good) is not None
    assert result.unsafe_records == 4


@pytest.mark.parametrize("status", [BATCH_STATUS_QUEUED, "succeeded"])
def test_an_imported_batch_does_not_start_generating(old: Path, new: Path, status: str) -> None:
    batches = old / "data" / "batches"
    batches.mkdir()
    record = BatchRecord(
        id="batch_1",
        spec=BatchSpec(name="b", media_type="video", model_id="storyboard-video", prompt="x"),
        status=status,
        items=[
            BatchItem(
                id=job_id,
                index=index,
                label="",
                stage_name="single",
                job_id=job_id,
                request=GenerationRequest(
                    media_type="video", prompt="x", model_id="storyboard-video"
                ),
            )
            for index, job_id in enumerate(["job_never_run"])
        ],
        created_at=NOW,
        updated_at=NOW,
    )
    (batches / "batch_1.json").write_text(record.model_dump_json())

    import_studio(old, studio_layout(new), [])
    with start(new):
        pass

    assert [job.id for job in JobRepository(new / "data" / "jobs.db").list()] == ["job_good"]


def test_a_failure_after_the_jobs_were_added_takes_them_back(
    old: Path, new: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    write = transfer.write_json_atomic

    def fail_on_works(path: Path, payload: object) -> None:
        if path.parent.name == "assets":
            raise OSError("disk full")
        write(path, payload)

    monkeypatch.setattr(transfer, "write_json_atomic", fail_on_works)
    with pytest.raises(OSError, match="disk full"):
        import_studio(old, studio_layout(new), [])

    assert JobRepository(new / "data" / "jobs.db").list() == []
    assert not list((new / "data").rglob("*.json")) and not (new / "outputs").exists()
