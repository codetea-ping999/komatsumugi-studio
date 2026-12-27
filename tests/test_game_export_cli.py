"""The command that puts library works straight into a game project."""

from __future__ import annotations

import contextlib
import io
import json
from unittest.mock import patch

from scripts import game_export
from tests.test_model3d_surfaces import StudioCase


class GameExportCommandTests(StudioCase):
    def setUp(self) -> None:
        super().setUp()
        self.project = self.client.post("/projects", json={"name": "森の冒険"}).json()["id"]
        self.game = self.root / "game"
        self.game.mkdir()
        (self.game / "project.godot").touch()
        self.models = self.game / "komatsumugi_studio" / "game_pack" / "Models"
        patcher = patch.object(game_export, "_call", self.call)
        patcher.start()
        self.addCleanup(patcher.stop)

    def call(self, _base_url: str, path: str, body: dict | None = None):  # noqa: ANN201
        """The API without a socket."""

        response = self.client.get(path) if body is None else self.client.post(path, json=body)
        self.assertLess(response.status_code, 300, response.text)
        return response.json()

    def add_model(self) -> str:
        asset_id = self.make_model(surface="wood")
        self.services.asset_repository.bind_project(asset_id, self.project)
        return asset_id

    def run_cli(self, *args: str) -> tuple[int, str]:
        output = io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            code = game_export.main(list(args))
        return code, output.getvalue()

    def export(self, *extra: str) -> tuple[int, str]:
        return self.run_cli("--project", "森の冒険", "--into", str(self.game), *extra)

    def test_a_project_goes_in_and_a_second_run_adds_without_touching_edits(self) -> None:
        self.add_model()
        code, output = self.export()
        self.assertEqual(code, 0, output)
        first = self.models / "model_wooden_box_001.glb"
        texture = self.models.parent / "Textures" / "model_wooden_box_001_BaseColor.png"
        original = first.read_bytes()
        texture.write_bytes(b"painted over")
        sidecar = self.models / "model_wooden_box_001.glb.import"
        sidecar.write_text("engine settings")

        self.add_model()
        for _ in range(2):
            code, output = self.export()
            self.assertEqual(code, 0, output)
            self.assertIn("model_wooden_box_001_BaseColor.png", output)
        self.assertIn("書き込み 0", output)
        self.assertEqual(texture.read_bytes(), b"painted over")
        self.assertEqual(first.read_bytes(), original)
        self.assertEqual(sidecar.read_text(), "engine settings")
        self.assertTrue((self.models / "model_wooden_box_002.glb").is_file())
        self.assertEqual(list(self.game.rglob("*.part")), [])

    def test_a_name_never_starts_to_mean_another_work(self) -> None:
        first = self.add_model()
        self.add_model()
        self.assertEqual(self.export()[0], 0)
        before = {path: path.read_bytes() for path in self.game.rglob("*") if path.is_file()}
        self.services.asset_repository.bind_project(first, None)
        code, output = self.export()
        self.assertEqual(code, 1)
        self.assertIn("--folder", output)
        after = {path: path.read_bytes() for path in self.game.rglob("*") if path.is_file()}
        self.assertEqual(before, after)
        self.assertEqual(self.export("--folder", "second")[0], 0)

    def test_someone_elses_folder_is_left_alone(self) -> None:
        self.add_model()
        folder = self.models.parent
        folder.mkdir(parents=True)
        (folder / "mine.txt").write_text("mine")
        code, _ = self.export()
        self.assertEqual(code, 1)
        self.assertEqual([path.name for path in folder.iterdir()], ["mine.txt"])
        (folder / "manifest.json").write_text(
            json.dumps({"schema": "komatsumugi-game-pack/1", "name": "別の作品集"})
        )
        code, output = self.export()
        self.assertEqual(code, 1)
        self.assertIn("別の作品集", output)

    def test_each_engine_is_recognised(self) -> None:
        self.assertEqual(game_export.detect_engine(self.game), "godot")
        unity, unreal, plain = (self.root / name for name in ("unity", "unreal", "plain"))
        for folder in (unity / "Assets", unity / "ProjectSettings", unreal, plain):
            folder.mkdir(parents=True)
        (unreal / "Quest.uproject").touch()
        self.assertEqual(game_export.detect_engine(unity), "unity")
        self.assertEqual(game_export.detect_engine(unreal), "unreal")
        self.assertIsNone(game_export.detect_engine(plain))
        self.add_model()
        for folder, place in (
            (unity, "Assets/KomatsumugiStudio"),
            (unreal, "KomatsumugiStudio"),
        ):
            code, output = self.run_cli("--project", self.project, "--into", str(folder))
            self.assertEqual(code, 0, output)
            self.assertTrue((folder / place / "game_pack" / "manifest.json").is_file())
        self.assertEqual(self.run_cli("--project", self.project, "--into", str(plain))[0], 1)

    def test_mistakes_get_a_sentence_not_a_traceback(self) -> None:
        self.assertIn("森の冒険", self.run_cli("--list")[1])
        for args in (
            ("--project", "森の冒険"),
            ("--project", "nope", "--into", str(self.game)),
            ("--project", "森の冒険", "--into", str(self.root / "nowhere")),
            ("--project", "森の冒険", "--into", str(self.game), "--folder", "../up"),
            ("--list", "--url", "http://example.com:8000"),
        ):
            with self.subTest(args=args):
                code, output = self.run_cli(*args)
                self.assertEqual(code, 1)
                self.assertTrue(output.startswith("! "), output)
        self.client.post("/projects", json={"name": "森の冒険"})
        self.assertIn(self.project, self.export()[1])

    def test_paths_outside_the_folder_are_refused(self) -> None:
        import zipfile

        pack = self.root / "bad.zip"
        with zipfile.ZipFile(pack, "w") as archive:
            archive.writestr("pack/../../evil.txt", "x")
        with self.assertRaises(game_export.ExportError):
            game_export.place_pack(pack, self.game, None)


def test_a_studio_that_is_not_running_is_explained(capsys) -> None:  # noqa: ANN001
    assert game_export.main(["--list", "--url", "http://127.0.0.1:9"]) == 1
    assert "起動してから" in capsys.readouterr().err
