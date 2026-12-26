"""GNM adapter unit/API contract tests. Real weights are explicitly opt-in."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from fastapi.testclient import TestClient

from apps.api.main import create_app
from bootstrap import create_application_services
from core.jobs.context import GenerationCancelled, GenerationContext
from core.model3d import TriangleMesh
from core.models.gnm_body import ENV_ROOT, IDENTITY_SHA256, configured_gnm_body
from generators.model3d.gnm_provider import validate_pose


class GnmBodyTests(TestCase):
    def test_unconfigured_is_unavailable_and_not_queued(self) -> None:
        with patch.dict(os.environ, {ENV_ROOT: ""}), TemporaryDirectory() as tmp:
            root = Path(tmp)
            services = create_application_services(
                db_path=root / "jobs.db", output_dir=root / "outputs" / "images"
            )
            client = TestClient(create_app(services, start_job_runner=False))
            models = {m["id"]: m for m in client.get("/models?media_type=3d").json()["models"]}
            self.assertFalse(models["gnm-body-preview"]["is_available"])
            self.assertTrue(models["procedural-mesh"]["is_default"])
            response = client.post(
                "/generate/3d", json={"model_id": "gnm-body-preview", "prompt": "fixed mannequin"}
            )
            self.assertEqual(response.status_code, 422, response.text)
            self.assertIn("GNM Body", response.json()["detail"])
            self.assertIsNone(services.job_runner.run_once())

    def test_windows_provider_is_unavailable_even_when_operator_hints_exist(self) -> None:
        with (
            patch("core.models.gnm_body.sys.platform", "win32"),
            patch.dict(os.environ, {ENV_ROOT: "C:/synthetic"}),
            self.assertRaisesRegex(ValueError, "only been verified on macOS"),
        ):
            configured_gnm_body()

    def test_params_are_explicit_and_bounded(self) -> None:
        self.assertEqual(validate_pose({}), "neutral")
        self.assertEqual(validate_pose({"pose": "wave", "preview_size": 128}), "wave")
        for params in ({"pose": "spin"}, {"pose": ["wave"]}, {"pose": 1},
                       {"weight": "/etc/passwd"}, {"output_format": "obj"}, {"shape": "box"}):
            with self.subTest(params=params), self.assertRaises(ValueError):
                validate_pose(params)

    def test_job_contract_with_injected_synthetic_geometry(self) -> None:
        # No GNM installation or real human assets needed in ordinary CI.
        mesh = TriangleMesh(
            positions=[(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (0.0, 1.0, 0.0)],
            normals=[(0.0, 0.0, 1.0)] * 3, indices=[0, 1, 2],
        )
        with (
            TemporaryDirectory() as tmp,
            patch("core.models.gnm_body.configured_gnm_body"),
            patch("generators.model3d.generator.configured_gnm_body"),
            patch("generators.model3d.generator.build_gnm_mesh", return_value=mesh) as build,
        ):
            root = Path(tmp)
            services = create_application_services(
                db_path=root / "jobs.db", output_dir=root / "outputs" / "images"
            )
            client = TestClient(create_app(services, start_job_runner=False))
            response = client.post("/generate/3d", json={
                "model_id": "gnm-body-preview", "prompt": "fixed mannequin",
                "params": {"pose": "wave", "preview_size": 128},
            })
            self.assertEqual(response.status_code, 201, response.text)
            job = services.job_runner.run_once()
            assert job is not None
            self.assertEqual(job.status, "succeeded", job.error_message)
            assert job.result is not None
            self.assertEqual(job.status, "succeeded", job.error_message)
            self.assertEqual(build.call_args.args[0], "wave")
            metadata = job.result.metadata
            self.assertFalse(metadata["provenance"]["prompt_applied"])
            self.assertFalse(metadata["provenance"]["seed_applied"])
            self.assertFalse(metadata["provenance"]["source_revision_verified"])
            self.assertEqual(metadata["model3d"]["triangle_count"], 1)
            self.assertTrue(metadata["model3d"]["validation"]["valid"])
            gallery = client.get("/gallery?media_type=3d").json()
            self.assertEqual(len(gallery), 1)
            self.assertTrue(gallery[0]["output_path"].endswith(".glb"))
            self.assertTrue(Path(job.result.previews[0]).exists())
            detail = client.get(f"/gallery/{gallery[0]['asset_id']}").json()
            self.assertTrue(detail["can_replay_without_seed"])
            self.assertIsNone(detail["request_snapshot"]["seed"])
            rerun = client.post(
                f"/gallery/{gallery[0]['asset_id']}/reuse",
                json={"action": "rerun", "seed_mode": "same"},
            )
            self.assertEqual(rerun.status_code, 201, rerun.text)
            derived = services.job_runner.run_once()
            assert derived is not None
            self.assertEqual(derived.status, "succeeded", derived.error_message)
            self.assertEqual(build.call_args.args[0], "wave")
            self.assertEqual(build.call_count, 2)
            self.assertIsNone(derived.request.seed)
            self.assertNotIn("reference_asset_path", derived.result.metadata["params"])
            override = client.post(
                f"/gallery/{gallery[0]['asset_id']}/reuse",
                json={"action": "rerun", "seed_mode": "same", "params": {"pose": "neutral"}},
            )
            self.assertEqual(override.status_code, 422, override.text)

    def test_reuse_rejects_unavailable_provider_and_invalid_pose_before_side_effects(self) -> None:
        mesh = TriangleMesh(
            positions=[(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (0.0, 1.0, 0.0)],
            normals=[(0.0, 0.0, 1.0)] * 3, indices=[0, 1, 2],
        )
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            services = create_application_services(
                db_path=root / "jobs.db", output_dir=root / "outputs" / "images"
            )
            client = TestClient(create_app(services, start_job_runner=False))
            with (
                patch("core.models.gnm_body.configured_gnm_body"),
                patch("generators.model3d.generator.configured_gnm_body"),
                patch("generators.model3d.generator.build_gnm_mesh", return_value=mesh),
            ):
                response = client.post("/generate/3d", json={
                    "model_id": "gnm-body-preview", "prompt": "fixed mannequin",
                    "params": {"pose": "wave", "preview_size": 128},
                })
                self.assertEqual(response.status_code, 201, response.text)
                job = services.job_runner.run_once()
                assert job is not None
                self.assertEqual(job.status, "succeeded", job.error_message)
            asset_id = client.get("/gallery?media_type=3d").json()[0]["asset_id"]
            replay = f"/gallery/{asset_id}/reuse"
            baseline = client.get("/jobs").json()
            detail = client.get(f"/gallery/{asset_id}").json()
            self.assertTrue(detail["can_replay_without_seed"])
            for platform, env_root, payload, expected in (
                ("win32", "C:/synthetic", {"seed_mode": "same"}, "only been verified on macOS"),
                ("darwin", "", {"seed_mode": "same"}, "opt-in"),
            ):
                with (
                    self.subTest(platform=platform),
                    patch("core.models.gnm_body.sys.platform", platform),
                    patch.dict(os.environ, {ENV_ROOT: env_root}),
                ):
                    response = client.post(replay, json=payload)
                    self.assertEqual(response.status_code, 422, response.text)
                    self.assertIn(expected, response.json()["detail"])
                    self.assertEqual(client.get("/jobs").json(), baseline)
                    self.assertEqual(client.get(f"/gallery/{asset_id}").json(), detail)
            with patch("generators.model3d.generator.configured_gnm_body"):
                response = client.post(replay, json={
                    "action": "variation", "params": {"pose": "spin"},
                })
                self.assertEqual(response.status_code, 422, response.text)
                self.assertIn("pose must be neutral or wave", response.json()["detail"])
            self.assertEqual(client.get("/jobs").json(), baseline)
            self.assertEqual(client.get(f"/gallery/{asset_id}").json(), detail)
            self.assertIsNone(services.job_runner.run_once())

    def test_worker_geometry_is_validated_and_parsed_to_typed_vectors(self) -> None:
        from generators.model3d.gnm_provider import _read_mesh

        with (
            TemporaryDirectory() as tmp,
            patch("generators.model3d.gnm_provider.VERTICES", 3),
            patch("generators.model3d.gnm_provider.TRIANGLES", 1),
        ):
            path = Path(tmp) / "mesh.json"
            valid = {
                "identity_sha256": IDENTITY_SHA256, "pose": "wave",
                "positions": [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
                "normals": [[0, 0, 1]] * 3, "indices": [0, 1, 2],
            }
            path.write_text(json.dumps(valid), encoding="utf-8")
            mesh = _read_mesh(path, "wave")
            self.assertEqual(mesh.positions[1], (1.0, 0.0, 0.0))
            self.assertEqual(mesh.normals[0], (0.0, 0.0, 1.0))
            self.assertEqual(mesh.indices, [0, 1, 2])
            bad = [
                {"positions": None},
                {"normals": [[0, 0, 1]]},
                {"normals": [[True, 0, 1]] * 3},
                {"positions": [[10**500, 0, 0]] * 3},
                {"indices": [0, 1, 3]},
                {"identity_sha256": "wrong"},
            ]
            for replacement in bad:
                with self.subTest(replacement=list(replacement)), self.assertRaises(ValueError):
                    path.write_text(json.dumps({**valid, **replacement}), encoding="utf-8")
                    _read_mesh(path, "wave")

    def test_worker_rejects_bad_weight_before_importing_gnm(self) -> None:
        from core.models.gnm_body import WEIGHT_SHA256
        worker = Path(__file__).resolve().parents[1] / "generators/model3d/gnm_worker.py"
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            weight = root / "fake.npz"
            weight.write_bytes(b"synthetic corrupt weight")
            result = root / "mesh.json"
            run = subprocess.run(
                [sys.executable, "-I", "-B", str(worker),
                 "--source", str(root / "missing-source"), "--weight", str(weight),
                 "--sha256", WEIGHT_SHA256, "--pose", "neutral", "--output", str(result)],
                capture_output=True, timeout=10, check=False,
            )
            self.assertEqual(run.returncode, 3)
            self.assertFalse(result.exists())

    def test_pre_cancelled_worker_never_spawns(self) -> None:
        from generators.model3d.gnm_provider import build_gnm_mesh
        with (
            patch("generators.model3d.gnm_provider.configured_gnm_body"),
            patch("generators.model3d.gnm_provider.subprocess.Popen") as popen,
            self.assertRaises(GenerationCancelled),
        ):
            build_gnm_mesh("neutral", GenerationContext(is_cancelled=lambda: True))
        popen.assert_not_called()

    def test_direct_worker_timeout_and_mid_cancel_kill_and_remove_temp(self) -> None:
        from generators.model3d.gnm_provider import build_gnm_mesh
        for failure in ("timeout", "cancel"):
            with (
                self.subTest(failure=failure),
                patch("generators.model3d.gnm_provider.configured_gnm_body"),
                patch("generators.model3d.gnm_provider.subprocess.Popen") as popen,
                patch("generators.model3d.gnm_provider._TIMEOUT_SECONDS", 0),
            ):
                process = popen.return_value.__enter__.return_value
                process.poll.return_value = None
                if failure == "timeout":
                    with self.assertRaisesRegex(RuntimeError, "worker timed out"):
                        build_gnm_mesh("neutral", None)
                else:
                    cancel_checks = iter([False, True])
                    with self.assertRaises(GenerationCancelled):
                        build_gnm_mesh(
                            "neutral", GenerationContext(is_cancelled=lambda: next(cancel_checks))
                        )
                process.kill.assert_called_once_with()
                process.wait.assert_called_once_with(timeout=5)
                self.assertFalse(popen.call_args.kwargs["cwd"].exists())

    def test_oversize_geometry_rejected_before_parsing(self) -> None:
        from generators.model3d.gnm_provider import _read_mesh
        with (
            TemporaryDirectory() as tmp,
            patch("generators.model3d.gnm_provider._MAX_GEOMETRY_BYTES", 3),
        ):
            path = Path(tmp) / "geometry.json"
            path.write_bytes(b"{}  ")
            with self.assertRaisesRegex(ValueError, "exceeds its size limit"):
                _read_mesh(path, "neutral")

    def test_invalid_glb_cleanup_leaves_no_gallery_asset(self) -> None:
        mesh = TriangleMesh(
            positions=[(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (0.0, 1.0, 0.0)],
            normals=[(0.0, 0.0, 1.0)] * 3, indices=[0, 1, 2],
        )
        with (
            TemporaryDirectory() as tmp,
            patch("core.models.gnm_body.configured_gnm_body"),
            patch("generators.model3d.generator.configured_gnm_body"),
            patch("generators.model3d.generator.build_gnm_mesh", return_value=mesh),
            patch("generators.model3d.generator.evaluate_model3d_output",
                  return_value=({}, {"validation": {"valid": False}})),
        ):
            root = Path(tmp)
            services = create_application_services(
                db_path=root / "jobs.db", output_dir=root / "outputs" / "images"
            )
            client = TestClient(create_app(services, start_job_runner=False))
            response = client.post("/generate/3d", json={
                "model_id": "gnm-body-preview", "prompt": "fixed mannequin",
                "params": {"pose": "wave", "preview_size": 128},
            })
            self.assertEqual(response.status_code, 201, response.text)
            job = services.job_runner.run_once()
            assert job is not None
            self.assertEqual(job.status, "failed")
            self.assertIn("GLB failed Studio structural validation", job.error_message or "")
            self.assertEqual(client.get("/gallery?media_type=3d").json(), [])
            self.assertEqual(list(root.rglob("*.glb")), [])
            self.assertEqual(list(root.rglob("*_preview.png")), [])
