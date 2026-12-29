"""Moving works between Studio folders: nothing is lost, nothing is overwritten."""

from __future__ import annotations

import hashlib
import json
import shutil
import sqlite3
import subprocess
from datetime import datetime, timezone
from pathlib import Path

import pytest

from core.assets import AssetRepository, _stable_asset_id
from core.jobs import JobRecord
from core.schemas import GenerationRequest, GenerationResult
from core.storage.ownership import DataDirectoryOwnership
from core.storage.repositories.job_repository import JobRepository
from core.studio import transfer
from core.studio.layout import StudioManageError, studio_layout, version_key
from core.studio.transfer import import_studio, pack_studio, plan_import

NOW = datetime(2026, 12, 1, tzinfo=timezone.utc)


def make_studio(root: Path, *, version: str = "1.1.0", env: str = "") -> Path:
    for folder in ("scripts", "core", "models"):
        (root / folder).mkdir(parents=True)
    (root / "scripts" / "run_studio.sh").write_text("")
    (root / "VERSION").write_text(version + "\n")
    (root / ".env.example").write_text(
        "API_PORT=8000\nLOG_LEVEL=INFO\nMAX_CACHED_MODELS=1\nDB_PATH=./data/jobs.db\nAPI_HOST=127.0.0.1\n"
    )
    if env:
        (root / ".env").write_text(env)
    return root


def add_work(
    root: Path, job_id: str, *, status: str = "succeeded", recorded: str | None = None
) -> str:
    """One finished image with its job, asset record, project and story."""

    path = recorded or f"outputs/images/{job_id}.png"
    file = root / "outputs" / "images" / f"{job_id}.png"
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_bytes(f"pixels of {job_id}".encode())
    job = JobRecord(
        id=job_id,
        media_type="image",
        status=status,
        request=GenerationRequest(media_type="image", prompt="a cat", model_id="m"),
        result=GenerationResult(job_id=job_id, status="succeeded", outputs=[path], previews=[path])
        if status == "succeeded"
        else None,
        created_at=NOW,
        updated_at=NOW,
        completion_state="done" if status == "succeeded" else "pending",
    )
    JobRepository(root / "data" / "jobs.db").create(job)
    AssetRepository(root / "data" / "assets").sync_job(job)
    asset_id = _stable_asset_id(job_id, path)
    stories = root / "data" / "stories"
    stories.mkdir(exist_ok=True)
    (stories / f"story_{job_id}.json").write_text(json.dumps({"id": f"story_{job_id}", "asset_ids": [asset_id]}))
    return asset_id


def snapshot(root: Path) -> dict[str, str]:
    return {
        str(path.relative_to(root)): hashlib.sha256(path.read_bytes()).hexdigest()
        for path in sorted(root.rglob("*"))
        if path.is_file()
    }


@pytest.fixture
def old(tmp_path: Path) -> Path:
    return make_studio(tmp_path / "old", version="1.0.0")


@pytest.fixture
def new(tmp_path: Path) -> Path:
    return make_studio(tmp_path / "new")


def run_import(source: Path, target: Path, **options):
    return import_studio(source, studio_layout(target), [], **options)


def test_import_brings_works_and_leaves_the_source_untouched(old: Path, new: Path) -> None:
    asset_id = add_work(old, "job_a")
    add_work(new, "job_b")
    before = snapshot(old)

    plan = plan_import(old, studio_layout(new), [])
    assert (plan.works, plan.new_works, plan.stories, plan.missing_files) == (1, 1, 1, 0)
    result = run_import(old, new)

    assert (result.works_added, result.jobs_added) == (1, 1)
    assert snapshot(old) == before
    jobs = JobRepository(new / "data" / "jobs.db")
    assert {job.id for job in jobs.list()} == {"job_a", "job_b"}
    asset = AssetRepository(new / "data" / "assets").get(asset_id)
    assert asset is not None
    assert (new / asset.path).read_bytes() == b"pixels of job_a"


def test_importing_twice_adds_nothing_and_keeps_later_edits(old: Path, new: Path) -> None:
    asset_id = add_work(old, "job_a")
    run_import(old, new)
    AssetRepository(new / "data" / "assets").set_favorite(asset_id, True)

    result = run_import(old, new)

    assert (result.works_added, result.jobs_added, result.files_added) == (0, 0, 0)
    asset = AssetRepository(new / "data" / "assets").get(asset_id)
    assert asset is not None and asset.favorite


def test_works_recorded_on_windows_open_here_under_one_id(old: Path, new: Path) -> None:
    old_id = add_work(old, "job_w", recorded="outputs\\images\\job_w.png")

    run_import(old, new)

    job = JobRepository(new / "data" / "jobs.db").get("job_w")
    assert job is not None and job.result is not None
    here = str(Path("outputs/images/job_w.png"))
    new_id = _stable_asset_id("job_w", here)
    assert job.result.outputs == [here]
    repository = AssetRepository(new / "data" / "assets")
    # What startup recovery does; it must find the imported record, not add another.
    repository.sync_job(job)
    assert [asset.id for asset in repository.list_all()] == [new_id]
    story = (new / "data" / "stories" / "story_job_w.json").read_text()
    assert new_id in story and old_id not in story


def test_works_move_between_different_output_folders(tmp_path: Path, new: Path) -> None:
    source = make_studio(tmp_path / "custom", env=f"OUTPUT_DIR={tmp_path / 'art'}\n")
    add_work(source, "job_c", recorded=str(tmp_path / "art" / "images" / "job_c.png"))
    (source / "outputs").rename(tmp_path / "art")

    run_import(source, new)

    [asset] = AssetRepository(new / "data" / "assets").list_all()
    assert asset.path == "outputs/images/job_c.png"
    assert (new / asset.path).is_file()


def test_unfinished_jobs_are_not_started_here(old: Path, new: Path) -> None:
    add_work(old, "job_waiting", status="queued")
    result = run_import(old, new)
    assert (result.unfinished_jobs, result.jobs_added) == (1, 0)
    assert JobRepository(new / "data" / "jobs.db").list() == []


def test_a_row_that_cannot_be_read_is_left_out(old: Path, new: Path) -> None:
    add_work(old, "job_ok")
    add_work(old, "job_bad")
    with sqlite3.connect(old / "data" / "jobs.db") as connection:
        connection.execute("UPDATE jobs SET request_json = '{' WHERE id = 'job_bad'")
    result = run_import(old, new)
    assert (result.jobs_added, result.unreadable_jobs) == (1, 1)
    assert [job.id for job in JobRepository(new / "data" / "jobs.db").list()] == ["job_ok"]


@pytest.mark.parametrize("fail_at", ["copy_file_atomic", "write_json_atomic", "database"])
def test_a_failure_part_way_leaves_both_folders_as_they_were(
    old: Path, new: Path, monkeypatch: pytest.MonkeyPatch, fail_at: str
) -> None:
    add_work(old, "job_a")
    add_work(old, "job_b")
    add_work(new, "job_c")
    before_old, before_new = snapshot(old), snapshot(new)

    if fail_at == "database":
        def broken(*_args):
            raise sqlite3.OperationalError("disk I/O error")

        monkeypatch.setattr(JobRepository, "insert_raw_rows", broken)
    else:
        real = getattr(transfer, fail_at)
        calls = []

        def second_call_fails(*args):
            calls.append(args)
            if len(calls) == 2:
                raise OSError("disk full")
            return real(*args)

        monkeypatch.setattr(transfer, fail_at, second_call_fails)

    with pytest.raises((OSError, sqlite3.Error)):
        run_import(old, new)

    assert snapshot(old) == before_old
    assert snapshot(new) == before_new


def test_cancelling_takes_back_what_was_copied(old: Path, new: Path) -> None:
    add_work(old, "job_a")
    add_work(old, "job_b")
    before = snapshot(new)
    copied: list[int] = []
    with pytest.raises(StudioManageError) as error:
        run_import(
            old, new, progress=lambda *_: copied.append(1), cancelled=lambda: bool(copied)
        )
    assert error.value.code == "cancelled"
    assert snapshot(new) == before


def test_a_running_source_is_refused(old: Path, new: Path) -> None:
    add_work(old, "job_a")
    owner = DataDirectoryOwnership(old / "data")
    owner.acquire()
    try:
        for action in (lambda: plan_import(old, studio_layout(new), []), lambda: run_import(old, new)):
            with pytest.raises(StudioManageError) as error:
                action()
            assert error.value.code == "source_running"
    finally:
        owner.release()


def test_refused_sources(old: Path, new: Path, tmp_path: Path) -> None:
    def code(source: Path) -> str:
        with pytest.raises(StudioManageError) as error:
            plan_import(source, studio_layout(new), [])
        return error.value.code

    assert code(old) == "no_works"
    assert code(tmp_path) == "not_a_studio"
    assert code(tmp_path / "gone") == "invalid_source"
    add_work(new, "job_n")
    assert code(new) == "same_studio"
    newer = make_studio(tmp_path / "newer", version="9.0.0")
    add_work(newer, "job_x")
    assert code(newer) == "newer_version"
    add_work(old, "job_a")
    (old / ".env").write_text("OUTPUT_DIR=$HOME/art\n")
    assert code(old) == "unsupported_layout"


def test_settings_follow_without_paths_or_network_exposure(old: Path, new: Path) -> None:
    add_work(old, "job_a")
    (old / ".env").write_text(
        "API_PORT=8123\nLOG_LEVEL=DEBUG\nMAX_CACHED_MODELS=2\nAPI_HOST=0.0.0.0\n"
        "ALLOW_UNSAFE_API_BIND=1\nSTORYBOARD_FONT_PATH=/fonts/a.ttf\nDB_PATH=./data/jobs.db\n"
    )
    (new / ".env").write_text("# mine\nAPI_PORT=8000\nLOG_LEVEL=WARNING\n")

    result = run_import(old, new)

    assert result.settings_applied == ("API_PORT", "MAX_CACHED_MODELS")
    assert (new / ".env").read_text() == (
        "# mine\nAPI_PORT=8123\nLOG_LEVEL=WARNING\nMAX_CACHED_MODELS=2\n"
    )
    assert result.settings_backup is not None
    assert "API_PORT=8000" in result.settings_backup.read_text()
    plan = plan_import(old, studio_layout(new), [])
    assert plan.settings.kept == ("LOG_LEVEL",)
    assert "API_HOST" in plan.settings.skipped and "ALLOW_UNSAFE_API_BIND" in plan.settings.skipped


def test_settings_from_someone_else_cannot_run_anything(
    old: Path, new: Path, tmp_path: Path
) -> None:
    add_work(old, "job_a")
    canary = tmp_path / "ran"
    (old / ".env.example").write_text("PATH=\nWEB_TITLE=\n")  # the source's list is not trusted
    hostile = {
        "WEB_TITLE": f"x$(touch {canary})",
        "WEB_B": f"x;touch {canary}",
        "LOG_LEVEL": f"x;touch {canary}",
        "MAX_CACHED_MODELS": f"`touch {canary}`",
        "API_PORT": f"'8'$(touch {canary})'8'",
        "PATH": "evil",
        "PYTHONSTARTUP": "evil.py",
        "BASH_ENV": "evil.sh",
        "ALLOW_CLOUD_PROVIDERS": "true",
        "ALLOW_REMOTE_TEXT_ENDPOINTS": "true",
        "LOCAL_PROMPT_LLM_URL": "http://127.0.0.1@evil.example/v1",
        "VOICEVOX_BASE_URL": '"http://127.0.0.1:50099"  ',
    }
    (old / ".env").write_text("".join(f"{key}={value}\n" for key, value in hostile.items()))
    with (new / ".env.example").open("a") as example:
        example.write("LOCAL_PROMPT_LLM_URL=\nALLOW_CLOUD_PROVIDERS=false\n")

    result = run_import(old, new)

    assert result.settings_applied == ("VOICEVOX_BASE_URL",)
    assert (new / ".env").read_text() == "VOICEVOX_BASE_URL=http://127.0.0.1:50099\n"
    skipped = plan_import(old, studio_layout(new), []).settings.skipped
    assert set(skipped) == hostile.keys() - {"VOICEVOX_BASE_URL"}
    subprocess.run(["bash", "-c", f"set -a; source '{new / '.env'}'"], check=True)
    assert not canary.exists()


def test_every_setting_that_can_be_carried_is_safe_to_source(old: Path, new: Path) -> None:
    add_work(old, "job_a")
    (old / ".env").write_text("LOG_LEVEL='DEBUG'\nAPI_PORT=8123 # mine\n")

    run_import(old, new)

    assert (new / ".env").read_text() == "LOG_LEVEL=DEBUG\nAPI_PORT=8123\n"


def test_packed_folder_carries_works_to_another_computer(
    old: Path, new: Path, tmp_path: Path
) -> None:
    asset_id = add_work(old, "job_a")
    (old / ".env").write_text("LOG_LEVEL=DEBUG\nLOCAL_TEXT_ENDPOINT_API_KEY=hunter2\n")
    (old / "models" / "loras").mkdir()
    (old / "models" / "loras" / "mine.safetensors").write_bytes(b"lora")
    usb = tmp_path / "usb"
    usb.mkdir()

    # The Studio keeps running while it is packed.
    owner = DataDirectoryOwnership(old / "data")
    owner.acquire()
    try:
        bundle = pack_studio(studio_layout(old), usb, [])
    finally:
        owner.release()

    assert not any("hunter2" in path.read_text(errors="ignore") for path in bundle.rglob("*") if path.is_file())
    shutil.rmtree(old)
    result = run_import(bundle, new)
    assert result.works_added == 1
    assert AssetRepository(new / "data" / "assets").get(asset_id) is not None
    assert (new / "models" / "loras" / "mine.safetensors").read_bytes() == b"lora"
    assert "LOG_LEVEL=DEBUG" in (new / ".env").read_text()


def test_pack_refuses_the_studio_folder_and_cleans_up_after_a_failure(
    old: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    add_work(old, "job_a")
    with pytest.raises(StudioManageError) as error:
        pack_studio(studio_layout(old), old / "outputs", [])
    assert error.value.code == "invalid_destination"

    usb = tmp_path / "usb"
    usb.mkdir()

    def broken(*_args):
        raise OSError("disk full")

    monkeypatch.setattr(transfer, "_snapshot_database", broken)
    with pytest.raises(OSError):
        pack_studio(studio_layout(old), usb, [])
    assert list(usb.iterdir()) == []


def test_unrelated_files_next_to_custom_folders_are_not_copied(tmp_path: Path, new: Path) -> None:
    pictures = tmp_path / "Pictures"
    source = make_studio(tmp_path / "custom", env=f"OUTPUT_DIR={pictures}\n")
    add_work(source, "job_c", recorded=str(pictures / "images" / "job_c.png"))
    (source / "outputs").rename(pictures)
    (pictures / "family").mkdir()
    (pictures / "family" / "private.jpg").write_bytes(b"x")
    run_import(source, new)
    assert not (new / "outputs" / "family").exists()


def test_version_order() -> None:
    names = ["1.1.0-rc.2", "1.1.0-rc.10", "1.1.0", "1.1.1", "1.2.0-rc.1", "1.10.0"]
    assert sorted(names, key=version_key) == names
