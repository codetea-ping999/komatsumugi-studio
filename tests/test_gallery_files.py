"""Downloading and exporting works, and how the API reports its own faults."""

from __future__ import annotations

from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase, mock
from urllib.parse import unquote

from fastapi.testclient import TestClient

from apps.api.main import create_app
from bootstrap import create_application_services


class GalleryFileTests(TestCase):
    def setUp(self) -> None:
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.services = create_application_services(
            db_path=root / "jobs.db",
            output_dir=root / "outputs" / "images",
        )
        self.client = TestClient(
            create_app(self.services, start_job_runner=False),
            raise_server_exceptions=False,
        )

    def _make_asset(self, prompt: str) -> str:
        self.client.post("/generate/3d", json={"prompt": prompt, "model_id": "procedural-mesh"})
        job = self.services.job_runner.run_once()
        assert job is not None and job.result is not None
        self.assertEqual(job.status, "succeeded", job.error_message)
        self.shape_source = job.result.metadata["provenance"]["shape_source"]
        return self.client.get("/gallery?media_type=3d").json()[0]["asset_id"]

    def test_download_and_export_are_named_after_the_prompt(self) -> None:
        asset_id = self._make_asset("赤い/立方体: ../試作")

        download = self.client.get(f"/gallery/{asset_id}/download")
        self.assertEqual(download.status_code, 200)
        disposition = unquote(download.headers["content-disposition"])
        self.assertIn("attachment", disposition)
        self.assertIn("赤い-立方体-試作_", disposition)
        self.assertIn(".glb", disposition)

        export = self.client.post(f"/gallery/{asset_id}/export", json={})
        self.assertEqual(export.status_code, 200, export.text)
        self.assertTrue(Path(export.json()["export_path"]).name.startswith("赤い-立方体-試作_"))

    def test_a_missing_file_is_a_conflict_not_a_crash(self) -> None:
        asset_id = self._make_asset("cube")
        asset = self.services.asset_repository.get(asset_id)
        assert asset is not None
        Path(asset.path).unlink()

        for response in (
            self.client.get(f"/gallery/{asset_id}/download"),
            self.client.post(f"/gallery/{asset_id}/export", json={}),
        ):
            self.assertEqual(response.status_code, 409)
            self.assertIn("Asset file is missing", response.json()["detail"])
        self.assertEqual(self.client.get("/gallery/nope/download").status_code, 404)

    def test_the_shape_source_tells_a_guess_from_a_match(self) -> None:
        self._make_asset("赤い立方体")
        self.assertEqual(self.shape_source, "keyword")
        self._make_asset("かわいい猫")
        self.assertEqual(self.shape_source, "fallback")

    def test_the_web_ui_can_read_an_unexpected_fault(self) -> None:
        with mock.patch.object(self.services.asset_repository, "get", side_effect=RuntimeError("x")):
            response = self.client.get(
                "/gallery/any/download", headers={"origin": "http://localhost:5173"}
            )
        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.json(), {"detail": "Internal Server Error"})
        self.assertEqual(
            response.headers["access-control-allow-origin"], "http://localhost:5173"
        )
