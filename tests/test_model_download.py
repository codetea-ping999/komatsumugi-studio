"""Licence-gated model downloads: manifest spec, the download job and its API."""

from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any
from unittest import mock

from pydantic import ValidationError

from core import model_download
from core.model_download import (
    DOWNLOAD_MARKER,
    DownloadBusyError,
    DownloadNotOfferedError,
    LicenseNotAcceptedError,
    ModelDownloadManager,
    remove_stale_downloads,
)
from core.model_install import DestinationNotEmptyError
from core.models.manifest import ModelDownloadSpec, ModelManifest
from tests.test_api_models import (
    _DIFFUSERS_INDEX,
    IMPORT_ERROR,
    _write_diffusers_pipeline,
    _write_manifest,
)

_REVISION = "0123456789abcdef0123456789abcdef01234567"


def _spec(**overrides: Any) -> dict[str, Any]:
    spec: dict[str, Any] = {
        "source": "huggingface",
        "repo_id": "example/tiny-sdxl",
        "revision": _REVISION,
        "allow_patterns": ["model_index.json", "*/config.json", "*/*.safetensors"],
        "approx_size_bytes": 1000,
        "license_name": "Apache-2.0",
        "license_url": "https://www.apache.org/licenses/LICENSE-2.0",
        "commercial_use": True,
    }
    spec.update(overrides)
    return spec


def _manifest(destination: Path, *, runtime: str = "diffusers", **download: Any) -> ModelManifest:
    return ModelManifest.model_validate(
        {
            "id": "tiny-sdxl-local",
            "public_id": "tiny-sdxl",
            "display_name": "Tiny SDXL",
            "media_type": "image",
            "task_type": "text-to-image",
            "provider": "local",
            "runtime": runtime,
            "local_path": str(destination),
            "loader": "diffusers_image_loader",
            "download": _spec(**download),
        }
    )


class _FakeProcess:
    """Stands in for the download child process."""

    def __init__(self, *, returncode: int = 0, stderr: str = "", block: bool = False) -> None:
        self.returncode: int | None = None
        self._final = returncode
        self._stderr = stderr
        self._release = threading.Event()
        if not block:
            self._release.set()
        self.terminated = False

    def poll(self) -> int | None:
        if self._release.is_set() and self.returncode is None:
            self.returncode = self._final
        return self.returncode

    def terminate(self) -> None:
        self.terminated = True
        self._final = -15
        self._release.set()

    def kill(self) -> None:
        self.terminate()

    def wait(self, timeout: float | None = None) -> int:
        if not self._release.wait(timeout):
            raise subprocess.TimeoutExpired("download", timeout or 0)
        self.poll()
        assert self.returncode is not None
        return self.returncode

    def error_output(self) -> str:
        return self._stderr

    def finish(self) -> None:
        self._release.set()


def _manager(
    *,
    process: _FakeProcess | None = None,
    write_pipeline: bool = True,
    free: int = 10**15,
    spawned: list[Path] | None = None,
) -> ModelDownloadManager:
    def spawner(_spec: ModelDownloadSpec, target: Path) -> _FakeProcess:
        if spawned is not None:
            spawned.append(target)
        if write_pipeline:
            _write_diffusers_pipeline(target, _DIFFUSERS_INDEX)
        return process or _FakeProcess()

    return ModelDownloadManager(
        planner=lambda spec: spec.approx_size_bytes,
        spawner=spawner,
        free_space=lambda _path: free,
        poll_seconds=0.01,
    )


def _wait_for_download(manager: ModelDownloadManager, job_id: str) -> None:
    for _ in range(500):
        if manager.get(job_id).status == "downloading":
            return
        threading.Event().wait(0.01)
    raise AssertionError("the download did not start")


class DownloadSpecTests(unittest.TestCase):
    def test_a_branch_name_is_refused_so_the_files_cannot_change(self) -> None:
        with self.assertRaises(ValidationError):
            ModelDownloadSpec.model_validate(_spec(revision="main"))

    def test_patterns_that_select_pickled_weights_are_refused(self) -> None:
        for pattern in ("*.bin", "unet/diffusion_pytorch_model.bin", "*.ckpt", "model.pt"):
            with self.subTest(pattern=pattern), self.assertRaises(ValidationError):
                ModelDownloadSpec.model_validate(_spec(allow_patterns=[pattern]))

    def test_patterns_must_stay_inside_the_repository(self) -> None:
        for pattern in ("/etc/passwd", "../other/model.safetensors"):
            with self.subTest(pattern=pattern), self.assertRaises(ValidationError):
                ModelDownloadSpec.model_validate(_spec(allow_patterns=[pattern]))

    def test_licence_url_must_be_https(self) -> None:
        with self.assertRaises(ValidationError):
            ModelDownloadSpec.model_validate(_spec(license_url="http://example.com/licence"))

    @mock.patch("core.model_readiness._cuda_available", return_value=True)
    def test_every_shipped_download_spec_is_valid_and_pinned(self, _cuda: Any) -> None:
        root = Path(__file__).resolve().parent.parent / "models" / "manifests"
        offered = []
        for path in sorted(root.glob("*/*.json")):
            manifest = ModelManifest.model_validate(json.loads(path.read_text(encoding="utf-8")))
            if manifest.download is not None:
                offered.append(manifest.public_model_id)
                self.assertIsNotNone(model_download.offered_download(manifest), path.name)
        self.assertIn("ssd-1b", offered)
        self.assertIn("anime-sdxl", offered)
        self.assertIn("learned-video", offered)
        self.assertIn("wan2.2-ti2v-5b", offered)


class OfferedDownloadTests(unittest.TestCase):
    def test_runtimes_whose_files_cannot_be_checked_get_no_download(self) -> None:
        with TemporaryDirectory() as tmp:
            manifest = _manifest(Path(tmp) / "m", runtime="procedural")
        self.assertIsNone(model_download.offered_download(manifest))

    def test_a_model_this_machine_cannot_run_gets_no_download(self) -> None:
        with TemporaryDirectory() as tmp:
            manifest = _manifest(Path(tmp) / "m")
        manifest.default_params["requires_cuda"] = True
        with mock.patch("core.model_readiness._cuda_available", return_value=False):
            self.assertIsNone(model_download.offered_download(manifest))
        with mock.patch("core.model_readiness._cuda_available", return_value=True):
            self.assertIsNotNone(model_download.offered_download(manifest))


class ModelDownloadManagerTests(unittest.TestCase):
    def test_download_is_placed_and_the_download_folder_removed(self) -> None:
        with TemporaryDirectory() as tmp:
            destination = Path(tmp) / "models" / "tiny-sdxl"
            spawned: list[Path] = []
            manager = _manager(spawned=spawned)
            job = manager.start(_manifest(destination), accepted_license="Apache-2.0")
            finished = manager.wait(job.id, timeout=10)

            self.assertEqual(finished.status, "done", finished.message)
            self.assertTrue(finished.is_available)
            self.assertTrue((destination / "model_index.json").is_file())
            self.assertEqual(len(spawned), 1)
            self.assertTrue(spawned[0].name.startswith(f".tiny-sdxl{DOWNLOAD_MARKER}"))
            self.assertFalse(spawned[0].exists())
            self.assertEqual(finished.downloaded_bytes, finished.total_bytes)

    def test_the_licence_must_be_accepted_by_name(self) -> None:
        with TemporaryDirectory() as tmp:
            manager = _manager()
            with self.assertRaises(LicenseNotAcceptedError):
                manager.start(_manifest(Path(tmp) / "m"), accepted_license="MIT")
            self.assertIsNone(manager.active())

    def test_a_manifest_without_a_download_is_refused(self) -> None:
        with TemporaryDirectory() as tmp:
            manifest = _manifest(Path(tmp) / "m").model_copy(update={"download": None})
            with self.assertRaises(DownloadNotOfferedError):
                _manager().start(manifest, accepted_license="Apache-2.0")

    def test_only_one_download_runs_at_a_time(self) -> None:
        with TemporaryDirectory() as tmp:
            process = _FakeProcess(block=True)
            manager = _manager(process=process)
            first = manager.start(_manifest(Path(tmp) / "a"), accepted_license="Apache-2.0")
            try:
                with self.assertRaises(DownloadBusyError):
                    manager.start(_manifest(Path(tmp) / "b"), accepted_license="Apache-2.0")
            finally:
                process.finish()
                manager.wait(first.id, timeout=10)

    def test_cancel_stops_the_process_and_deletes_the_partial_files(self) -> None:
        with TemporaryDirectory() as tmp:
            destination = Path(tmp) / "models" / "tiny-sdxl"
            process = _FakeProcess(block=True)
            spawned: list[Path] = []
            manager = _manager(process=process, spawned=spawned)
            job = manager.start(_manifest(destination), accepted_license="Apache-2.0")
            for _ in range(500):
                if spawned and manager.get(job.id).status == "downloading":
                    break
                threading.Event().wait(0.01)
            manager.cancel(job.id)
            finished = manager.wait(job.id, timeout=10)

            self.assertEqual(finished.status, "cancelled")
            self.assertTrue(process.terminated)
            self.assertFalse(spawned[0].exists())
            self.assertFalse(destination.exists())

    def test_not_enough_disk_space_fails_before_downloading(self) -> None:
        with TemporaryDirectory() as tmp:
            spawned: list[Path] = []
            manager = _manager(free=10, spawned=spawned)
            job = manager.start(_manifest(Path(tmp) / "m"), accepted_license="Apache-2.0")
            finished = manager.wait(job.id, timeout=10)
        self.assertEqual(finished.status, "failed")
        self.assertEqual(finished.error_code, "insufficient_space")
        self.assertEqual(spawned, [])

    def test_existing_files_are_reported_before_anything_is_downloaded(self) -> None:
        with TemporaryDirectory() as tmp:
            destination = Path(tmp) / "models" / "tiny-sdxl"
            destination.mkdir(parents=True)
            (destination / "mine.safetensors").write_bytes(b"mine")
            spawned: list[Path] = []
            manager = _manager(spawned=spawned)
            with self.assertRaises(DestinationNotEmptyError):
                manager.start(_manifest(destination), accepted_license="Apache-2.0")
            self.assertEqual(spawned, [])

            job = manager.start(
                _manifest(destination), accepted_license="Apache-2.0", replace=True
            )
            self.assertEqual(manager.wait(job.id, timeout=10).status, "done")
            kept = list(destination.parent.glob("*/mine.safetensors"))
        self.assertEqual(len(kept), 1)
        self.assertNotEqual(kept[0].parent, destination)

    def test_the_sign_in_command_uses_the_studio_venv(self) -> None:
        with TemporaryDirectory() as tmp:
            name = "hf.exe" if os.name == "nt" else "hf"
            executable = Path(tmp) / "my venv" / name
            executable.parent.mkdir()
            python = str(executable.parent / "python")
            with mock.patch.object(model_download.sys, "executable", python):
                self.assertEqual(model_download.login_command(), "hf auth login")
                executable.touch()
                self.assertTrue(
                    model_download.login_command().endswith(f'"{executable}" auth login')
                )

    def test_a_gated_repository_asks_the_user_to_sign_in(self) -> None:
        with TemporaryDirectory() as tmp:
            process = _FakeProcess(
                returncode=1, stderr="huggingface_hub.errors.GatedRepoError: 401 Client Error"
            )
            manager = _manager(process=process, write_pipeline=False)
            job = manager.start(_manifest(Path(tmp) / "m"), accepted_license="Apache-2.0")
            finished = manager.wait(job.id, timeout=10)
        self.assertEqual(finished.status, "failed")
        self.assertEqual(finished.error_code, "login_required")
        self.assertIn("auth login", finished.message)

    def test_an_incomplete_download_is_reported_and_not_placed(self) -> None:
        with TemporaryDirectory() as tmp:
            destination = Path(tmp) / "models" / "tiny-sdxl"

            def spawner(_spec: ModelDownloadSpec, target: Path) -> _FakeProcess:
                pipeline = _write_diffusers_pipeline(target, _DIFFUSERS_INDEX)
                (pipeline / "vae" / "model.safetensors").unlink()
                return _FakeProcess()

            manager = ModelDownloadManager(
                planner=lambda spec: spec.approx_size_bytes,
                spawner=spawner,
                free_space=lambda _path: 10**15,
                poll_seconds=0.01,
            )
            job = manager.start(_manifest(destination), accepted_license="Apache-2.0")
            finished = manager.wait(job.id, timeout=10)
            self.assertEqual(finished.status, "failed")
            self.assertEqual(finished.error_code, "incomplete_source")
            self.assertFalse((destination / "model_index.json").exists())


class SpawnDownloadTests(unittest.TestCase):
    def test_the_child_uses_plain_http_so_progress_keeps_moving(self) -> None:
        with (
            TemporaryDirectory() as tmp,
            mock.patch.object(model_download.subprocess, "Popen") as popen,
        ):
            model_download.spawn_download(ModelDownloadSpec.model_validate(_spec()), Path(tmp))
        self.assertEqual(popen.call_args.kwargs["env"]["HF_HUB_DISABLE_XET"], "1")

    def test_a_finished_download_exits_cleanly_while_the_api_runs(self) -> None:
        # The API keeps its end of stdin open, so the child must be able to exit
        # while its parent watch is still waiting on that pipe.
        body = b"{}"

        class Hub(BaseHTTPRequestHandler):
            def _reply(self, payload: bytes, content_type: str) -> None:
                self.send_response(200)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(payload)))
                self.send_header("ETag", '"abc123"')
                self.send_header("X-Repo-Commit", _REVISION)
                self.end_headers()
                if self.command == "GET":
                    self.wfile.write(payload)

            def do_GET(self) -> None:
                if self.path.startswith("/api/models/"):
                    info = {
                        "id": "example/tiny",
                        "sha": _REVISION,
                        "siblings": [{"rfilename": "model_index.json"}],
                    }
                    self._reply(json.dumps(info).encode(), "application/json")
                else:
                    self._reply(body, "application/octet-stream")

            do_HEAD = do_GET

            def log_message(self, format: str, *args: Any) -> None:
                pass

        with TemporaryDirectory() as tmp, ThreadingHTTPServer(("127.0.0.1", 0), Hub) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            endpoint = f"http://127.0.0.1:{server.server_address[1]}"
            try:
                with mock.patch.dict(os.environ, {"HF_ENDPOINT": endpoint, "HF_HUB_OFFLINE": "0"}):
                    child = model_download.spawn_download(
                        ModelDownloadSpec.model_validate(_spec()), Path(tmp)
                    )
                assert isinstance(child, model_download._SubprocessDownload)
                process = child._process
                try:
                    returncode = process.wait(timeout=60)
                    self.assertEqual(returncode, 0, child.error_output())
                    self.assertEqual((Path(tmp) / "model_index.json").read_bytes(), body)
                finally:
                    process.kill()
                    process.wait()
                    if process.stdin is not None:
                        process.stdin.close()
            finally:
                server.shutdown()

    def test_the_child_exits_when_the_api_dies_without_stopping_it(self) -> None:
        # A server that accepts the connection and never answers keeps the real
        # child busy, like a transfer in progress.
        with TemporaryDirectory() as tmp, socket.create_server(("127.0.0.1", 0)) as server:
            endpoint = f"http://127.0.0.1:{server.getsockname()[1]}"
            with mock.patch.dict(os.environ, {"HF_ENDPOINT": endpoint, "HF_HUB_OFFLINE": "0"}):
                child = model_download.spawn_download(
                    ModelDownloadSpec.model_validate(_spec()), Path(tmp)
                )
            assert isinstance(child, model_download._SubprocessDownload)
            process = child._process
            try:
                server.settimeout(60)
                connection, _address = server.accept()
                with connection:
                    self.assertIsNone(process.poll())
                    # The OS closes the API's end of this pipe when the API dies.
                    self.assertIsNotNone(process.stdin)
                    process.stdin.close()
                    self.assertNotEqual(process.wait(timeout=10), 0)
            finally:
                process.kill()
                process.wait()


class RemoveStaleDownloadsTests(unittest.TestCase):
    def test_leftover_download_folders_are_deleted(self) -> None:
        with TemporaryDirectory() as tmp:
            destination = Path(tmp) / "models" / "sdxl"
            leftover = destination.parent / f".sdxl{DOWNLOAD_MARKER}abc123"
            leftover.mkdir(parents=True)
            (leftover / "part.incomplete").write_text("x", encoding="utf-8")
            unrelated = destination.parent / ".other.download-abc"
            unrelated.mkdir()
            remove_stale_downloads([destination])
            self.assertTrue(leftover.exists(), "a recent folder without an owner may be in use")
            remove_stale_downloads([destination], now=time.time() + 2 * 3600)
            self.assertFalse(leftover.exists())
            self.assertTrue(unrelated.exists())

    def test_a_download_owned_by_another_running_api_is_kept(self) -> None:
        with TemporaryDirectory() as tmp:
            destination = Path(tmp) / "models" / "tiny-sdxl"
            process = _FakeProcess(block=True)
            spawned: list[Path] = []
            manager = _manager(process=process, spawned=spawned)
            job = manager.start(_manifest(destination), accepted_license="Apache-2.0")
            _wait_for_download(manager, job.id)
            try:
                # Run the cleanup in another process, as a second API would.
                subprocess.run(
                    [
                        sys.executable,
                        "-c",
                        "import sys; from pathlib import Path; "
                        "from core.model_download import remove_stale_downloads; "
                        "remove_stale_downloads([Path(sys.argv[1])])",
                        str(destination),
                    ],
                    cwd=Path(__file__).resolve().parents[1],
                    check=True,
                    timeout=60,
                )
                self.assertTrue(spawned[0].exists())
            finally:
                process.finish()
            self.assertEqual(manager.wait(job.id, timeout=10).status, "done")
            self.assertFalse(list(destination.glob(".*owner*")))

    def test_a_download_whose_api_is_gone_is_deleted_at_once(self) -> None:
        with TemporaryDirectory() as tmp:
            destination = Path(tmp) / "models" / "sdxl"
            leftover = destination.parent / f".sdxl{DOWNLOAD_MARKER}abc123"
            leftover.mkdir(parents=True)
            dead = subprocess.Popen([sys.executable, "-c", "pass"])
            dead.wait(timeout=30)
            (leftover / ".import-owner").write_text(f"{dead.pid}\n", encoding="utf-8")
            remove_stale_downloads([destination])
            self.assertFalse(leftover.exists())


@unittest.skipIf(IMPORT_ERROR is not None, f"API dependencies missing: {IMPORT_ERROR}")
class ModelDownloadApiTests(unittest.TestCase):
    def _client(self, root: Path, destination: Path, manager: ModelDownloadManager) -> Any:
        from fastapi.testclient import TestClient

        from apps.api.main import create_app
        from bootstrap import create_application_services

        manifest_root = root / "manifests"
        _write_manifest(
            manifest_root / "image" / "tiny-sdxl.json",
            json.loads(_manifest(destination).model_dump_json(exclude_none=True)),
        )
        services = create_application_services(
            manifest_root=manifest_root,
            db_path=root / "jobs.db",
            output_dir=root / "outputs" / "images",
        )
        app = create_app(services, start_job_runner=False)
        app.state.model_downloads = manager
        return TestClient(app, base_url="http://127.0.0.1:8000", client=("127.0.0.1", 50000))

    def test_models_list_carries_the_download_offer(self) -> None:
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            client = self._client(root, root / "models" / "tiny", _manager())
            model = client.get("/models").json()["models"][0]
        self.assertEqual(
            model["download"],
            {
                "repo_id": "example/tiny-sdxl",
                "page_url": "https://huggingface.co/example/tiny-sdxl",
                "approx_size_bytes": 1000,
                "license_name": "Apache-2.0",
                "license_url": "https://www.apache.org/licenses/LICENSE-2.0",
                "commercial_use": True,
                "requires_login": False,
                "login_command": None,
            },
        )

    def test_download_runs_and_makes_the_model_available(self) -> None:
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            manager = _manager()
            client = self._client(root, root / "models" / "tiny", manager)
            started = client.post(
                "/models/tiny-sdxl/download",
                json={"media_type": "image", "accept_license": "Apache-2.0"},
            )
            self.assertEqual(started.status_code, 202, started.text)
            job_id = started.json()["id"]
            manager.wait(job_id, timeout=10)
            status = client.get(f"/models/downloads/{job_id}").json()
            listed = client.get("/models/downloads").json()
            model = client.get("/models").json()["models"][0]
        self.assertEqual(status["status"], "done", status)
        self.assertIsNone(listed["active"])
        self.assertEqual(listed["recent"][0]["id"], job_id)
        self.assertTrue(model["is_available"])

    def test_stopping_the_api_stops_the_download_and_deletes_its_folder(self) -> None:
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            destination = root / "models" / "tiny-sdxl"
            process = _FakeProcess(block=True)
            spawned: list[Path] = []
            manager = _manager(process=process, spawned=spawned)
            try:
                with self._client(root, destination, manager):
                    job = manager.start(_manifest(destination), accepted_license="Apache-2.0")
                    _wait_for_download(manager, job.id)
                self.assertTrue(process.terminated)
                self.assertEqual(manager.get(job.id).status, "cancelled")
                self.assertFalse(spawned[0].exists())
            finally:
                process.finish()

    def test_wrong_licence_is_refused_with_a_code(self) -> None:
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            client = self._client(root, root / "models" / "tiny", _manager())
            response = client.post(
                "/models/tiny-sdxl/download",
                json={"media_type": "image", "accept_license": "something else"},
            )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["detail"]["code"], "license_not_accepted")

    def test_other_machines_and_web_pages_cannot_start_a_download(self) -> None:
        from fastapi.testclient import TestClient

        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            client = self._client(root, root / "models" / "tiny", _manager())
            remote = TestClient(client.app, client=("203.0.113.9", 50000))
            body = {"media_type": "image", "accept_license": "Apache-2.0"}
            from_remote = remote.post("/models/tiny-sdxl/download", json=body)
            from_site = client.post(
                "/models/tiny-sdxl/download",
                json=body,
                headers={"Origin": "https://evil.example"},
            )
        self.assertEqual(from_remote.status_code, 403)
        self.assertEqual(from_site.status_code, 403)

    def test_unknown_download_is_404(self) -> None:
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            client = self._client(root, root / "models" / "tiny", _manager())
            response = client.get("/models/downloads/nope")
        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json()["detail"]["code"], "download_not_found")


if __name__ == "__main__":
    unittest.main()
