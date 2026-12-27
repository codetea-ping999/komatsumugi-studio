"""Making a model lighter with the Blender on this computer.

Most tests use a stand-in program, so they need no Blender; the last class runs
the real script when one is installed.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
import sys
import time
from unittest import skipIf, skipUnless
from unittest.mock import patch
import zipfile

from core.model3d import extract_textures, inspect_glb, read_container, write_container
from core.model3d import blender
from core.model3d.blender import BlenderError, find_blender, run_blender_script

from tests.test_model3d_surfaces import StudioCase

_STAND_IN = """#!{python}
import json, shutil, sys, time
if "--version" in sys.argv:
    print("Blender {version}")
    sys.exit(0)
mode = {mode!r}
job_path, answer_path = sys.argv[sys.argv.index("--") + 1:]
job = json.load(open(job_path))
if mode == "fail":
    print("Error: something broke")
    sys.exit(1)
if mode == "hang":
    time.sleep(60)
for level in job["levels"]:
    shutil.copyfile(job["source"], level["path"])
if job["collision"]:
    shutil.copyfile(job["source"], job["collision"])
json.dump({{"argv": sys.argv[1:]}}, open(answer_path, "w"))
"""
REAL_BLENDER = find_blender()


class OptimizeCase(StudioCase):
    def optimize(self, asset_id: str, **params: object):  # noqa: ANN201
        return self.client.post(
            "/generate/3d-from-asset",
            json={"task_type": "optimize-3d", "asset_id": asset_id, "params": params},
        )

    def result(self, asset_id: str, **params: object):  # noqa: ANN201
        response = self.optimize(asset_id, **params)
        self.assertEqual(response.status_code, 201, response.text)
        asset = self.services.asset_repository.get(self.run_next())
        assert asset is not None
        return asset

    def packed(self, asset_id: str, engine: str) -> tuple[dict[str, bytes], dict]:
        response = self.client.post(
            "/game-packs", json={"engine": engine, "name": "g", "asset_ids": [asset_id]}
        )
        self.assertEqual(response.status_code, 201, response.text)
        with zipfile.ZipFile(response.json()["pack_path"]) as archive:
            files = {name[2:]: archive.read(name) for name in archive.namelist()}
        return files, json.loads(files["manifest.json"])


@skipIf(sys.platform == "win32", "the stand-in is a script with a shebang")
class StandInTests(OptimizeCase):
    def use(self, *, version: str = "5.2.0 LTS", mode: str = "copy") -> None:
        path = self.root / f"blender-{mode}-{version.split()[0]}"
        path.write_text(_STAND_IN.format(python=sys.executable, version=version, mode=mode))
        path.chmod(0o755)
        change = patch.dict(os.environ, {"BLENDER_PATH": str(path)})
        change.start()
        self.addCleanup(change.stop)

    def test_the_studio_says_whether_blender_can_be_used(self) -> None:
        self.use()
        self.assertEqual(
            self.client.get("/generate/3d-tools").json()["blender"],
            {"available": True, "version": "5.2.0", "problem": None},
        )
        self.use(version="3.6.1")
        self.assertEqual(
            self.client.get("/generate/3d-tools").json()["blender"]["problem"], "too_old"
        )
        with patch.dict(os.environ, {"BLENDER_PATH": str(self.root / "nowhere")}):
            self.assertEqual(
                self.client.get("/generate/3d-tools").json()["blender"]["problem"], "not_found"
            )
            refused = self.optimize(self.make_model(), target_triangles=100, collision=True)
            self.assertEqual(refused.status_code, 422)
            self.assertIn("not found", refused.text)

    def test_the_extra_shapes_travel_with_the_model_into_a_pack(self) -> None:
        self.use()
        source_id = self.make_model(shape="sphere", detail="high", surface="metal")
        asset = self.result(
            source_id, target_triangles=400, distance_levels=True, collision=True
        )
        companions = asset.metadata["companions"]
        # A quarter of 400 is the smallest version still worth making.
        self.assertEqual([item["role"] for item in companions], ["lod1", "lod2", "collision"])
        self.assertNotIn(str(self.root), json.dumps(companions))
        self.assertEqual(asset.metadata["provenance"]["input_asset_id"], source_id)

        files, manifest = self.packed(asset.id, "unity")
        entry = manifest["files"][0]
        self.assertIs(entry["commercial_use"], True)
        self.assertEqual(
            [item["file"].rsplit("_", 1)[1] for item in entry["companions"]],
            ["lod1.glb", "lod2.glb", "collision.glb"],
        )
        for item in entry["companions"]:
            self.assertIn(item["file"], files)
        self.assertIn("LOD Group", files["README.md"].decode())

        files, manifest = self.packed(asset.id, "godot")
        # Godot makes its own distance versions, and reads the name of the hull.
        (item,) = manifest["files"][0]["companions"]
        self.assertEqual(item["role"], "collision")
        hull = self.root / "hull.glb"
        hull.write_bytes(files[item["file"]])
        document, _ = read_container(hull)
        names = [node["name"] for node in document["nodes"] if "mesh" in node]
        self.assertEqual(names, ["Collision-convcolonly"])

    def test_a_model_already_light_enough_is_kept_byte_for_byte(self) -> None:
        self.use()
        source_id = self.make_model(surface="brick")
        source = self.services.asset_repository.get(source_id)
        assert source is not None
        asset = self.result(
            source_id, target_triangles=100, distance_levels=True, collision=True
        )
        self.assertEqual(Path(asset.path).read_bytes(), Path(source.path).read_bytes())
        self.assertEqual([item["role"] for item in asset.metadata["companions"]], ["collision"])

    def test_requests_that_cannot_work_are_refused_before_queueing(self) -> None:
        self.use()
        model = self.make_model()
        for params in (
            {},
            {"target_triangles": 99},
            {"target_triangles": 500.5},
            {"target_triangles": True},
            {"target_triangles": 500, "collision": "yes"},
        ):
            with self.subTest(params=params):
                self.assertEqual(self.optimize(model, **params).status_code, 422)
        asset = self.services.asset_repository.get(model)
        assert asset is not None
        document, binary = read_container(asset.path)
        write_container({**document, "skins": [{"joints": [0]}]}, binary, asset.path)
        self.assertEqual(self.optimize(model, target_triangles=100).status_code, 422)

    def test_a_failure_leaves_no_files_and_says_what_blender_said(self) -> None:
        self.use(mode="fail")
        model = self.make_model(shape="sphere", detail="high")
        folder = Path(self.services.asset_repository.get(model).path).parent  # type: ignore[union-attr]
        before = sorted(folder.iterdir())
        self.assertEqual(self.optimize(model, target_triangles=100).status_code, 201)
        job = self.services.job_runner.run_once()
        assert job is not None
        self.assertEqual(job.status, "failed")
        self.assertIn("something broke", str(job.error_message))
        self.assertEqual(sorted(folder.iterdir()), before)

    def test_blender_is_stopped_on_cancel_and_on_timeout(self) -> None:
        self.use(mode="hang")
        job = {"source": "", "levels": [], "collision": None}

        def cancel() -> None:
            raise KeyboardInterrupt

        started = time.monotonic()
        with self.assertRaises(KeyboardInterrupt):
            run_blender_script("x.py", job, timeout_seconds=30, checkpoint=cancel)
        with self.assertRaisesRegex(BlenderError, "did not finish"):
            run_blender_script("x.py", job, timeout_seconds=0.2)
        self.assertLess(time.monotonic() - started, 10)

    def test_blender_starts_without_the_persons_settings_or_network(self) -> None:
        self.use()
        answer = run_blender_script(
            "x.py", {"source": "", "levels": [], "collision": None}, timeout_seconds=30
        )
        for flag in ("--background", "--factory-startup", "--disable-autoexec", "--offline-mode"):
            self.assertIn(flag, answer["argv"])

    def test_windows_prefers_the_newest_install(self) -> None:
        base = self.root / "Blender Foundation"
        for name in ("Blender 4.5", "Blender 5.10", "Blender 5.2"):
            (base / name).mkdir(parents=True)
            (base / name / "blender.exe").touch()
        with (
            patch.object(blender.sys, "platform", "win32"),
            patch.object(blender.shutil, "which", return_value=None),
            patch.dict(os.environ, {"ProgramFiles": str(self.root), "BLENDER_PATH": ""}),
        ):
            names = [path.parent.name for path in blender._candidates()]
        self.assertEqual(names, ["Blender 5.10", "Blender 5.2", "Blender 4.5"])


@skipUnless(REAL_BLENDER.available, "Blender is not installed")
class RealBlenderTests(OptimizeCase):
    def test_the_shape_gets_lighter_and_keeps_its_size_and_surface(self) -> None:
        source = self.services.asset_repository.get(
            self.make_model(shape="sphere", detail="high", surface="metal")
        )
        assert source is not None
        full = inspect_glb(source.path)
        asset = self.result(
            source.id, target_triangles=600, distance_levels=True, collision=True
        )
        light = inspect_glb(asset.path)
        self.assertLessEqual(light.triangle_count, 600)
        self.assertGreater(light.triangle_count, 500)
        for ours, theirs in zip(light.dimensions, full.dimensions, strict=True):
            self.assertAlmostEqual(ours, theirs, delta=0.03)
        self.assertEqual(
            {texture.slot for texture in extract_textures(asset.path)},
            {texture.slot for texture in extract_textures(source.path)},
        )
        counts = {item["role"]: item["triangle_count"] for item in asset.metadata["companions"]}
        self.assertLessEqual(counts["lod1"], 300)
        self.assertLessEqual(counts["lod2"], 150)
        self.assertLessEqual(counts["collision"], 255)
