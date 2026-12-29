"""Updating next to the old folder, and uninstalling without losing works."""

from __future__ import annotations

import hashlib
import io
import json
import subprocess
import tarfile
from pathlib import Path

import pytest

from core.storage.ownership import DataDirectoryOwnership
from core.studio import uninstall as uninstaller
from core.studio.layout import StudioManageError, studio_layout
from core.studio.transfer import import_studio
from core.studio.uninstall import RELEASE_ENTRIES, plan_uninstall, uninstall_studio
from core.studio.update import (
    LATEST_RELEASE_URL,
    Release,
    download_release,
    extract_release,
    is_newer,
    latest_release,
)
from tests.test_studio_transfer import add_work, make_studio, snapshot

REPO = Path(__file__).resolve().parents[1]


def _archive(version: str, *, extra: str | None = None) -> bytes:
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as bundle:
        for name, text in ((f"creative-ai-studio-v{version}/VERSION", version), (extra, "x")):
            if name:
                info = tarfile.TarInfo(name)
                info.size = len(text)
                bundle.addfile(info, io.BytesIO(text.encode()))
    return buffer.getvalue()


def _server(version: str, archive: bytes, *, checksum: str | None = None):
    base = "https://example.invalid/"
    name = f"creative-ai-studio-v{version}.tar.gz"
    digest = checksum or hashlib.sha256(archive).hexdigest()
    pages = {
        LATEST_RELEASE_URL: json.dumps(
            {
                "tag_name": f"v{version}",
                "html_url": base + "page",
                "assets": [
                    {"name": item, "browser_download_url": base + item}
                    for item in (name, "SHA256SUMS")
                ],
            }
        ).encode(),
        base + "SHA256SUMS": f"{digest}  {name}\n".encode(),
        base + name: archive,
    }
    return lambda url: io.BytesIO(pages[url])


def test_update_downloads_checks_and_unpacks_next_to_the_old_folder(tmp_path: Path) -> None:
    opener = _server("1.2.0", _archive("1.2.0"))
    release = latest_release(opener=opener)
    assert is_newer(release, "1.1.0") and not is_newer(release, "1.2.0")
    folder = extract_release(download_release(release, tmp_path, opener=opener), release, tmp_path)
    assert folder == tmp_path / "creative-ai-studio-v1.2.0"
    assert (folder / "VERSION").read_text() == "1.2.0"
    with pytest.raises(StudioManageError) as error:
        extract_release(tmp_path / "creative-ai-studio-v1.2.0.tar.gz", release, tmp_path)
    assert error.value.code == "folder_exists"


def test_update_refuses_a_download_that_does_not_match(tmp_path: Path) -> None:
    opener = _server("1.2.0", _archive("1.2.0"), checksum="0" * 64)
    with pytest.raises(StudioManageError) as error:
        download_release(latest_release(opener=opener), tmp_path, opener=opener)
    assert error.value.code == "checksum_mismatch"


@pytest.mark.parametrize(
    ("version", "extra"), [("1.2.0", "../escaped"), ("1.2.0", "second-top/file"), ("1.3.0", None)]
)
def test_update_refuses_an_archive_with_another_layout(
    tmp_path: Path, version: str, extra: str | None
) -> None:
    parent = tmp_path / "parent"
    parent.mkdir()
    archive = tmp_path / "a.tar.gz"
    archive.write_bytes(_archive(version, extra=extra))
    with pytest.raises(StudioManageError):
        extract_release(archive, Release("1.2.0", "", "", ""), parent)
    assert list(parent.iterdir()) == []
    assert not (tmp_path / "escaped").exists()


def test_update_reports_that_github_cannot_be_reached() -> None:
    def offline(_url: str):
        raise OSError("no network")

    with pytest.raises(StudioManageError) as error:
        latest_release(opener=offline)
    assert error.value.code == "update_unreachable"


@pytest.fixture
def studio(tmp_path: Path) -> Path:
    root = make_studio(tmp_path / "apps" / "studio")
    add_work(root, "job_a")
    (root / "models" / "loras").mkdir()
    (root / "models" / "loras" / "mine.safetensors").write_bytes(b"lora")
    (root / ".env").write_text("LOG_LEVEL=DEBUG\n")
    return root


def test_uninstall_keeps_works_that_a_new_studio_can_import(studio: Path, tmp_path: Path) -> None:
    result = uninstall_studio(plan_uninstall(studio_layout(studio)))
    assert result.folder_removed and not studio.exists()
    assert result.kept_in is not None and result.kept_in.parent == studio.parent

    fresh = make_studio(tmp_path / "fresh")
    imported = import_studio(result.kept_in, studio_layout(fresh), [])
    assert imported.works_added == 1
    assert (fresh / "outputs" / "images" / "job_a.png").is_file()
    assert (fresh / "models" / "loras" / "mine.safetensors").is_file()
    assert "LOG_LEVEL=DEBUG" in (fresh / ".env").read_text()


def test_uninstall_can_delete_works_but_never_other_files(studio: Path) -> None:
    (studio / "my-notes.txt").write_text("mine")
    neighbour = studio.parent / "neighbour.txt"
    neighbour.write_text("keep")
    plan = plan_uninstall(studio_layout(studio))
    assert plan.left == ("my-notes.txt",)
    result = uninstall_studio(plan, keep_works=False)
    assert result.kept_in is None and not result.folder_removed
    assert [item.name for item in studio.iterdir()] == ["my-notes.txt"]
    assert neighbour.is_file()


def test_uninstall_removes_nothing_when_works_cannot_be_set_aside(
    studio: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    before = snapshot(studio.parent)
    real = Path.rename

    def fail_on_data(self: Path, target: Path) -> Path:
        if self.name == "data" and self.parent == studio:
            raise OSError("in use")
        return real(self, target)

    monkeypatch.setattr(Path, "rename", fail_on_data)
    with pytest.raises(StudioManageError) as error:
        uninstall_studio(plan_uninstall(studio_layout(studio)))
    assert error.value.code == "keep_failed"
    assert snapshot(studio.parent) == before


def test_uninstall_leaves_works_kept_elsewhere(studio: Path, tmp_path: Path) -> None:
    art = tmp_path / "art"
    (studio / "outputs").rename(art)
    (studio / ".env").write_text(f"OUTPUT_DIR={art}\n")
    plan = plan_uninstall(studio_layout(studio))
    assert plan.outside == (art,)
    uninstall_studio(plan, keep_works=False)
    assert (art / "images" / "job_a.png").is_file()


def test_uninstall_does_not_follow_links(studio: Path, tmp_path: Path) -> None:
    shared = tmp_path / "shared-models"
    shared.mkdir()
    (shared / "weights.bin").write_bytes(b"w")
    (studio / "models" / "image").symlink_to(shared, target_is_directory=True)
    uninstall_studio(plan_uninstall(studio_layout(studio)))
    assert (shared / "weights.bin").is_file()


def test_uninstall_refuses_a_running_studio_and_a_git_checkout(studio: Path) -> None:
    owner = DataDirectoryOwnership(studio / "data")
    owner.acquire()
    try:
        with pytest.raises(StudioManageError) as error:
            uninstall_studio(plan_uninstall(studio_layout(studio)))
        assert error.value.code == "studio_running"
    finally:
        owner.release()
    (studio / ".git").mkdir()
    with pytest.raises(StudioManageError) as error:
        plan_uninstall(studio_layout(studio))
    assert error.value.code == "git_checkout"
    assert (studio / "data" / "jobs.db").is_file()


def test_release_entries_match_the_repository() -> None:
    listed = subprocess.run(
        ["git", "ls-files", "-z"], cwd=REPO, capture_output=True, text=True, check=False
    )
    if listed.returncode != 0 or not listed.stdout:
        pytest.skip("not a git checkout")
    tops = {name.split("/", 1)[0] for name in listed.stdout.split("\0") if name}
    assert tops <= RELEASE_ENTRIES
    assert uninstaller.CREATED_ENTRIES.isdisjoint(tops)
