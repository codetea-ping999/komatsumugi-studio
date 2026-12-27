"""The game export: folders, names, formats, licences and what is left out."""

from __future__ import annotations

import hashlib
import io
import json
from pathlib import Path
import wave
import zipfile

from PIL import Image

from core.assets import Asset
from core.game_pack import ascii_slug
from core.model3d import extract_textures
from tests.test_model3d_surfaces import StudioCase


class GamePackTests(StudioCase):
    def add(self, name: str, media_type: str, *, model_id: str = "sdxl", **extra: object) -> Asset:
        """Put one finished file into the library without running a model."""

        path = self.root / "outputs" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        if path.suffix == ".png":
            Image.new("RGB", (8, 4), "red").save(path)
        elif path.suffix == ".wav":
            with wave.open(str(path), "wb") as handle:
                handle.setnchannels(1)
                handle.setsampwidth(2)
                handle.setframerate(8000)
                handle.writeframes(b"\0\0" * 4000)
        else:
            path.write_bytes(b"data")
        fields: dict[str, object] = {
            "prompt": "Red Gem!",
            "title": name,
            "metadata": {},
            "project_id": None,
            "kind": media_type,
        }
        asset = Asset(
            id=f"asset-{name}",
            job_id=f"job-{name}",
            path=str(path),
            media_type=media_type,
            model_id=model_id,
            **{**fields, **extra},  # type: ignore[arg-type]
        )
        return self.services.asset_repository.create_or_update(asset)

    def pack(self, *assets: str, engine: str = "unity", **body: object):  # noqa: ANN201
        payload = {"engine": engine, **body}
        if assets:
            payload["asset_ids"] = list(assets)
        return self.client.post("/game-packs", json=payload)

    def open(self, response) -> tuple[dict[str, bytes], dict]:  # noqa: ANN001
        self.assertEqual(response.status_code, 201, response.text)
        with zipfile.ZipFile(response.json()["pack_path"]) as archive:
            self.assertIsNone(archive.testzip())
            files = {name: archive.read(name) for name in archive.namelist()}
        manifest = next(data for name, data in files.items() if name.endswith("/manifest.json"))
        return files, json.loads(manifest)

    def test_unity_pack_holds_each_kind_in_its_own_folder(self) -> None:
        image = self.add("a.png", "image")
        sound = self.add("b.wav", "audio", model_id="musicgen-small", prompt="剣の音")
        model_id = self.make_model(surface="brick")
        response = self.pack(image.id, sound.id, model_id, name="My Game")
        files, manifest = self.open(response)
        self.assertEqual(
            [entry["file"] for entry in manifest["files"]],
            [
                "Images/image_red_gem_001.png",
                "Audio/sound_001.wav",
                "Models/model_wooden_box_001.glb",
            ],
        )
        for entry in manifest["files"]:
            digest = hashlib.sha256(files[f"my_game/{entry['file']}"]).hexdigest()
            self.assertEqual(entry["sha256"], digest)
        self.assertEqual(manifest["files"][0]["width"], 8)
        self.assertEqual(manifest["files"][1]["duration_seconds"], 0.5)
        textures = manifest["files"][2]["textures"]
        self.assertLessEqual({"BaseColor", "Normal"}, {item["slot"] for item in textures})
        for item in textures:
            self.assertIn(f"my_game/{item['file']}", files)
        self.assertIn("glTFast", files["my_game/README.md"].decode())
        # Nobody else's machine needs to know where this library lives.
        self.assertNotIn(str(self.root), json.dumps(manifest))
        self.assertTrue(all(name.isascii() for name in files))
        body = response.json()
        self.assertEqual(body["file_count"], len(files))
        self.assertEqual(Path(body["pack_path"]).parent.name, "game")
        stored = self.services.asset_repository.get(image.id)
        assert stored is not None
        self.assertEqual(stored.export_paths, [body["pack_path"]])

    def test_unreal_gets_its_prefixes_and_a_flipped_normal_map(self) -> None:
        model_id = self.make_model(surface="stone")
        files, manifest = self.open(self.pack(model_id, engine="unreal", name="g"))
        entry = manifest["files"][0]
        self.assertTrue(entry["file"].startswith("Models/SM_"))
        asset = self.services.asset_repository.get(model_id)
        assert asset is not None
        source = next(t for t in extract_textures(asset.path) if t.slot == "Normal")
        name = next(item["file"] for item in entry["textures"] if item["slot"] == "Normal")
        self.assertTrue(name.startswith("Textures/T_"))
        before = Image.open(io.BytesIO(source.data)).convert("RGB").getpixel((3, 5))
        after = Image.open(io.BytesIO(files[f"g/{name}"])).getpixel((3, 5))
        self.assertEqual(after, (before[0], 255 - before[1], before[2]))

    def test_files_an_engine_cannot_read_are_listed_not_packed(self) -> None:
        image = self.add("a.png", "image")
        movie = self.add("m.mp4", "video")
        gif = self.add("g.gif", "video")
        gone = self.add("gone.png", "image")
        Path(gone.path).unlink()
        body = self.pack(image.id, movie.id, gif.id, gone.id, engine="godot").json()
        self.assertEqual(
            [(item["asset_id"], item["format"], item["reason"]) for item in body["skipped"]],
            [
                (movie.id, "mp4", "unsupported_format"),
                (gif.id, "gif", "unsupported_format"),
                (gone.id, "png", "missing_file"),
            ],
        )
        self.assertEqual(self.pack(movie.id, engine="unity").status_code, 201)

        refused = self.pack(gif.id)
        self.assertEqual(refused.status_code, 422)
        folder = Path(body["pack_path"]).parent
        self.assertEqual(list(folder.glob("*.part")), [])

    def test_licences_follow_the_chain_of_inputs(self) -> None:
        # MusicGen's weights are non-commercial; the catalogue says so.
        sound = self.add("b.wav", "audio", model_id="musicgen-small")
        unknown = self.add("u.png", "image", model_id="someone-elses")
        lora = self.add("l.png", "image", metadata={"params": {"lora_path": "x"}})
        derived = self.add(
            "d.png",
            "image",
            model_id="procedural-mesh",
            metadata={"params": {"input_asset_id": sound.id}},
        )
        clean = self.make_model()
        response = self.pack(sound.id, unknown.id, lora.id, derived.id, clean)
        body = response.json()
        self.assertEqual(body["non_commercial"], ["b.wav", "d.png"])
        self.assertEqual(body["unknown_terms"], ["u.png", "l.png"])
        _, manifest = self.open(response)
        self.assertEqual(
            [model["model_id"] for model in manifest["files"][3]["models"]],
            ["procedural-mesh", "musicgen-small"],
        )
        self.assertIs(manifest["files"][4]["commercial_use"], True)

    def test_a_finished_model_keeps_the_terms_of_the_one_it_came_from(self) -> None:
        # make_model names no model, as the simple form does.
        response = self.client.post(
            "/generate/3d-from-asset",
            json={
                "task_type": "finish-3d",
                "asset_id": self.make_model(),
                "params": {"height_m": 1.8},
            },
        )
        self.assertEqual(response.status_code, 201, response.text)
        response = self.pack(self.run_next())
        self.assertEqual(response.json()["unknown_terms"], [])
        _, manifest = self.open(response)
        self.assertIs(manifest["files"][0]["commercial_use"], True)

    def test_a_whole_project_and_the_request_rules(self) -> None:
        project = self.client.post("/projects", json={"name": "冒険"}).json()["id"]
        first = self.add("a.png", "image", project_id=project)
        self.add("other.png", "image")
        files, manifest = self.open(self.pack(project_id=project))
        self.assertEqual([entry["asset_id"] for entry in manifest["files"]], [first.id])
        self.assertEqual(manifest["name"], "冒険")
        self.assertIn("game_pack/README.md", files)
        self.assertEqual(self.pack().status_code, 422)
        self.assertEqual(self.pack(first.id, project_id=project).status_code, 422)
        self.assertEqual(self.pack("nope").status_code, 404)
        self.assertEqual(self.pack(project_id="nope").status_code, 404)
        self.assertEqual(self.pack(first.id, engine="roblox").status_code, 422)

    def test_two_packs_in_the_same_second_do_not_overwrite_each_other(self) -> None:
        image = self.add("a.png", "image")
        paths = {self.pack(image.id).json()["pack_path"] for _ in range(3)}
        self.assertEqual(len(paths), 3)

    def test_slugs_are_safe_on_every_engine(self) -> None:
        self.assertEqual(ascii_slug("Café  à/la: Carte"), "cafe_a_la_carte")
        self.assertEqual(ascii_slug("青い剣"), "")
        self.assertLessEqual(len(ascii_slug("a" * 90)), 32)
