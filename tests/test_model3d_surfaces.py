"""Weight-free surfaces, and the size/orientation pass on finished GLB files."""

from __future__ import annotations

import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

from fastapi.testclient import TestClient
import numpy as np
from PIL import Image

from apps.api.main import create_app
from bootstrap import create_application_services
from core.model3d import GlbError, extract_textures, fit_glb, inspect_glb
from core.model3d.glb import read_container, write_container
from generators.model3d.procedural import color_named_in
from generators.model3d.surfaces import SURFACES, build_surface

_SIZE = 64


def _pixels(data: bytes) -> np.ndarray:
    return np.asarray(Image.open(io.BytesIO(data)).convert("RGB"), dtype=float)


class SurfaceTests(TestCase):
    def test_every_surface_is_repeatable_and_tiles_without_a_seam(self) -> None:
        for surface in SURFACES:
            if surface == "none":
                continue
            with self.subTest(surface=surface):
                first = build_surface(surface, seed=5, size=_SIZE)
                again = build_surface(surface, seed=5, size=_SIZE)
                other = build_surface(surface, seed=6, size=_SIZE)
                self.assertEqual(first, again)
                self.assertNotEqual(first.base_color, other.base_color)
                image = _pixels(first.base_color)
                self.assertEqual(image.shape, (_SIZE, _SIZE, 3))
                for axis in (0, 1):
                    steps = np.abs(np.diff(image, axis=axis)).mean(axis=(2, 1 - axis))
                    seam = np.abs(image.take(0, axis) - image.take(-1, axis)).mean()
                    # The wrap is no more visible than the pattern's own edges.
                    self.assertLessEqual(seam, steps.max() + 3.0)

    def test_colour_words_and_material_words_are_told_apart(self) -> None:
        self.assertIsNotNone(color_named_in("赤い箱", materials=False))
        self.assertIsNone(color_named_in("金属の箱", materials=False))
        self.assertIsNone(color_named_in("木製の箱", materials=False))
        self.assertIsNotNone(color_named_in("木製の箱"))


class StudioCase(TestCase):
    def setUp(self) -> None:
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.services = create_application_services(
            db_path=self.root / "jobs.db", output_dir=self.root / "outputs" / "images"
        )
        self.client = TestClient(create_app(self.services, start_job_runner=False))

    def make_model(self, **params: object) -> str:
        """Generate one small 3D item and return its library id."""

        response = self.client.post(
            "/generate/3d",
            json={
                "prompt": "wooden box",
                "seed": 1,
                "params": {"shape": "box", "detail": "low", "preview_size": 64, **params},
            },
        )
        self.assertEqual(response.status_code, 201, response.text)
        return self.run_next()

    def run_next(self) -> str:
        job = self.services.job_runner.run_once()
        assert job is not None
        self.assertEqual(job.status, "succeeded", job.error_message)
        asset = self.services.asset_repository.get_primary_by_job(job.id)
        assert asset is not None
        return asset.id


class SurfacedModelTests(StudioCase):
    def test_a_surface_is_embedded_and_can_be_taken_out_again(self) -> None:
        asset = self.services.asset_repository.get(self.make_model(surface="wood"))
        assert asset is not None
        self.assertEqual(asset.metadata["params"]["surface"], "wood")
        textures = extract_textures(asset.path)
        self.assertEqual(
            {texture.slot for texture in textures},
            {"BaseColor", "Normal", "MetallicRoughness", "Occlusion"},
        )
        for texture in textures:
            self.assertEqual(Image.open(io.BytesIO(texture.data)).format, "PNG")
        self.assertTrue(asset.metadata["model3d"]["validation"]["valid"])

    def test_the_default_stays_plain(self) -> None:
        asset = self.services.asset_repository.get(self.make_model())
        assert asset is not None
        self.assertEqual(extract_textures(asset.path), [])

    def test_an_unknown_surface_is_refused_before_queueing(self) -> None:
        response = self.client.post(
            "/generate/3d", json={"prompt": "box", "params": {"surface": "lava"}}
        )
        self.assertEqual(response.status_code, 422)
        self.assertIn("surface", response.text)


class FinishTests(StudioCase):
    def finish(self, asset_id: str, **params: object):  # noqa: ANN201
        return self.client.post(
            "/generate/3d-from-asset",
            json={"task_type": "finish-3d", "asset_id": asset_id, "params": params},
        )

    def test_the_result_has_the_height_asked_for_and_stands_on_the_floor(self) -> None:
        source_id = self.make_model(surface="brick")
        source = self.services.asset_repository.get(source_id)
        assert source is not None
        before = Path(source.path).read_bytes()
        response = self.finish(source_id, height_m=1.8, up_axis="z", yaw_degrees=90)
        self.assertEqual(response.status_code, 201, response.text)
        result = self.services.asset_repository.get(self.run_next())
        assert result is not None
        self.assertAlmostEqual(inspect_glb(result.path).dimensions[1], 1.8, places=4)
        document, _ = read_container(Path(result.path))
        self.assertEqual(len(document["scenes"][document.get("scene", 0)]["nodes"]), 1)
        self.assertEqual(len(extract_textures(result.path)), len(extract_textures(source.path)))
        # The original is untouched and named as the input.
        self.assertEqual(Path(source.path).read_bytes(), before)
        self.assertEqual(result.metadata["provenance"]["input_asset_id"], source_id)
        self.assertEqual(result.model_id, source.used_model_id)
        self.assertEqual(result.model_id, "procedural-mesh")

        rerun = self.client.post(f"/gallery/{result.id}/reuse", json={"action": "rerun"})
        self.assertEqual(rerun.status_code, 201, rerun.text)
        again = self.services.asset_repository.get(self.run_next())
        assert again is not None
        # It starts from the original again, not from the finished copy.
        self.assertEqual(again.metadata["provenance"]["input_asset_id"], source_id)
        self.assertEqual(Path(again.path).read_bytes(), Path(result.path).read_bytes())

    def test_bad_settings_and_bad_sources_are_refused_before_queueing(self) -> None:
        source_id = self.make_model()
        cases: list[dict[str, object]] = [
            {},
            {"height_m": 0},
            {"height_m": True},
            {"height_m": 101},
            {"height_m": 1, "up_axis": "x"},
            {"height_m": 1, "yaw_degrees": "left"},
        ]
        for params in cases:
            with self.subTest(params=params):
                self.assertEqual(self.finish(source_id, **params).status_code, 422)
        self.assertEqual(self.finish("missing", height_m=1).status_code, 404)
        asset = self.services.asset_repository.get(source_id)
        assert asset is not None
        Path(asset.path).unlink()
        self.assertEqual(self.finish(source_id, height_m=1).status_code, 422)
        self.assertIsNone(self.services.job_runner.run_once())

    def test_a_deleted_project_does_not_block_finishing(self) -> None:
        source_id = self.make_model()
        self.services.asset_repository.bind_project(source_id, "gone")
        self.assertEqual(self.finish(source_id, height_m=1).status_code, 201)
        self.run_next()

    def test_a_rigged_model_is_refused_with_a_reason(self) -> None:
        asset = self.services.asset_repository.get(self.make_model())
        assert asset is not None
        document, binary = read_container(Path(asset.path))
        document["skins"] = [{"joints": [0]}]
        rigged = self.root / "rigged.glb"
        write_container(json.loads(json.dumps(document)), binary, rigged)
        with self.assertRaisesRegex(GlbError, "(?i)rig|bone|skin"):
            fit_glb(rigged, self.root / "out.glb", height_m=1.0)
        self.assertFalse((self.root / "out.glb").exists())
