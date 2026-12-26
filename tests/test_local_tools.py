"""The socket for heavy 3D models: a loopback program that is off by default."""

from __future__ import annotations

from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from unittest import TestCase

from fastapi.testclient import TestClient

from apps.api.main import create_app
from bootstrap import create_application_services
from core.model3d import TriangleMesh, write_glb
from core.models.local_tools import (
    LOCAL_TOOL_TASKS,
    LocalToolClient,
    LocalToolError,
    probe_local_tool,
    resolve_local_tool_endpoint,
)
from tests.test_model3d import _triangle


class FakeTool:
    """A bridge that answers with fixed states, so no model is involved."""

    def __init__(self, result: bytes, states: list[dict[str, object]]) -> None:
        self.states = list(states)
        self.deleted: list[str] = []
        self.received = b""
        tool = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args: object) -> None:
                return

            def reply(self, body: bytes, code: int = 200) -> None:
                self.send_response(code)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self) -> None:
                if self.path == "/health":
                    self.reply(json.dumps({"status": "ok", "tasks": ["image-to-3d", "texture-3d"]}).encode())
                elif self.path.endswith("/result"):
                    self.reply(result)
                else:
                    state = tool.states.pop(0) if len(tool.states) > 1 else tool.states[0]
                    self.reply(json.dumps(state).encode())

            def do_POST(self) -> None:
                tool.received = self.rfile.read(int(self.headers["Content-Length"]))
                self.reply(b'{"id": "job-1"}')

            def do_DELETE(self) -> None:
                tool.deleted.append(self.path)
                self.reply(b"{}")

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        self.thread = Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)


class LocalToolCase(TestCase):
    def setUp(self) -> None:
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.source = self.root / "source.png"
        self.source.write_bytes(b"picture")
        glb = self.root / "made.glb"
        mesh: TriangleMesh = _triangle()
        write_glb(mesh, glb, generator="test")
        self.glb = glb.read_bytes()

    def tool(self, *states: dict[str, object], result: bytes | None = None) -> FakeTool:
        tool = FakeTool(self.glb if result is None else result, list(states))
        self.addCleanup(tool.close)
        return tool


class ClientTests(LocalToolCase):
    def run_tool(
        self,
        tool: FakeTool,
        *,
        on_progress: Callable[[float], None] | None = None,
        checkpoint: Callable[[], None] | None = None,
    ) -> Path:
        target = self.root / "out.glb"
        LocalToolClient(tool.url, poll_seconds=0.01, timeout_seconds=5).run(
            "image-to-3d",
            self.source,
            target,
            prompt="箱",
            seed=7,
            on_progress=on_progress,
            checkpoint=checkpoint,
        )
        return target

    def test_a_job_is_sent_followed_saved_and_cleaned_up(self) -> None:
        tool = self.tool(
            {"status": "queued"}, {"status": "running", "progress": 0.5}, {"status": "succeeded"}
        )
        seen: list[float] = []
        self.assertEqual(self.run_tool(tool, on_progress=seen.append).read_bytes(), self.glb)
        self.assertEqual(seen, [0.5])
        self.assertIn(b"picture", tool.received)
        self.assertNotIn(b"source.png", tool.received)
        self.assertEqual(tool.deleted, ["/v1/jobs/job-1"])

    def test_failures_carry_the_tools_reason(self) -> None:
        tool = self.tool({"status": "failed", "error": "out of memory"})
        with self.assertRaisesRegex(LocalToolError, "out of memory"):
            self.run_tool(tool)
        self.assertEqual(tool.deleted, ["/v1/jobs/job-1"])
        with self.assertRaisesRegex(LocalToolError, "unknown status"):
            self.run_tool(self.tool({"status": "paused"}))

    def test_cancelling_here_stops_the_tool_too(self) -> None:
        tool = self.tool({"status": "running"})

        def stop() -> None:
            raise InterruptedError

        with self.assertRaises(InterruptedError):
            self.run_tool(tool, checkpoint=stop)
        self.assertEqual(tool.deleted, ["/v1/jobs/job-1"])

    def test_a_tool_that_is_not_running_is_named(self) -> None:
        tool = FakeTool(b"", [{"status": "running"}])
        tool.close()
        with self.assertRaisesRegex(LocalToolError, "Check that it is running"):
            self.run_tool(tool)

    def test_only_this_computer_is_accepted(self) -> None:
        self.assertEqual(
            resolve_local_tool_endpoint("http://127.0.0.1:8811/"), "http://127.0.0.1:8811"
        )
        for address in (
            "http://example.com:8811",
            "http://192.168.1.4:8811",
            "http://127.0.0.1.example.com",
            "https://127.0.0.1:8811",
            "http://user@127.0.0.1:8811",
            "http://127.0.0.1:8811/api",
            "http://127.0.0.1:99999",
        ):
            with self.subTest(address=address), self.assertRaises(ValueError):
                resolve_local_tool_endpoint(address)

    def test_probe_checks_the_task_not_only_the_port(self) -> None:
        tool = self.tool({"status": "running"})
        self.assertIsNone(probe_local_tool(tool.url, "image-to-3d", timeout_seconds=2))
        self.assertIn(
            "does not offer", probe_local_tool(tool.url, "rig-3d", timeout_seconds=2) or ""
        )


class StudioToolTests(LocalToolCase):
    def studio(self, endpoint: str | None):  # noqa: ANN201
        """A Studio whose texture tool points at ``endpoint``, or is left as shipped."""

        manifests = self.root / "manifests"
        shipped = Path("models/manifests/3d")
        (manifests / "3d").mkdir(parents=True)
        for path in shipped.glob("*.json"):
            data = json.loads(path.read_text(encoding="utf-8"))
            if endpoint and data["task_type"] == "texture-3d":
                data |= {"enabled": True, "remote_ref": endpoint}
            (manifests / "3d" / path.name).write_text(json.dumps(data), encoding="utf-8")
        services = create_application_services(
            db_path=self.root / "jobs.db",
            output_dir=self.root / "outputs" / "images",
            manifest_root=manifests,
        )
        client = TestClient(create_app(services, start_job_runner=False))
        client.post(
            "/generate/3d",
            json={"prompt": "箱", "seed": 1, "params": {"detail": "low", "preview_size": 64}},
        )
        job = services.job_runner.run_once()
        assert job is not None
        asset = services.asset_repository.get_primary_by_job(job.id)
        assert asset is not None
        return services, client, asset.id

    def test_the_shipped_sockets_are_off_and_hidden(self) -> None:
        services, client, asset_id = self.studio(None)
        shown = client.get("/models?media_type=3d").json()["models"]
        self.assertEqual([model["id"] for model in shown], ["procedural-mesh"])
        for task in LOCAL_TOOL_TASKS:
            with self.subTest(task=task):
                response = client.post(
                    "/generate/3d-from-asset", json={"task_type": task, "asset_id": asset_id}
                )
                self.assertEqual(response.status_code, 422)
        self.assertIsNone(services.job_runner.run_once())

    def test_an_enabled_tool_runs_as_an_ordinary_job(self) -> None:
        tool = self.tool({"status": "succeeded"})
        services, client, asset_id = self.studio(tool.url)
        response = client.post(
            "/generate/3d-from-asset",
            json={
                "task_type": "texture-3d",
                "asset_id": asset_id,
                "params": {"resolution": 1024},
            },
        )
        self.assertEqual(response.status_code, 201, response.text)
        job = services.job_runner.run_once()
        assert job is not None and job.result is not None
        self.assertEqual(job.status, "succeeded", job.error_message)
        self.assertEqual(Path(job.result.outputs[0]).read_bytes(), self.glb)
        self.assertEqual(job.result.metadata["model_id"], "texture-bridge")
        self.assertIn(b'"resolution": 1024', tool.received)
        self.assertNotIn(b"input_asset_id", tool.received)

    def test_a_result_that_is_not_a_model_fails_and_leaves_nothing(self) -> None:
        tool = self.tool({"status": "succeeded"}, result=b"<html>oops</html>")
        services, client, asset_id = self.studio(tool.url)
        before = set((self.root / "outputs").rglob("*.*"))
        client.post(
            "/generate/3d-from-asset", json={"task_type": "texture-3d", "asset_id": asset_id}
        )
        job = services.job_runner.run_once()
        assert job is not None
        self.assertEqual(job.status, "failed")
        self.assertEqual(set((self.root / "outputs").rglob("*.*")), before)

    def test_an_enabled_tool_that_is_not_running_is_refused_up_front(self) -> None:
        tool = FakeTool(b"", [{"status": "running"}])
        tool.close()
        _, client, asset_id = self.studio(tool.url)
        response = client.post(
            "/generate/3d-from-asset", json={"task_type": "texture-3d", "asset_id": asset_id}
        )
        self.assertEqual(response.status_code, 422)
        self.assertIn("not running", response.text)
