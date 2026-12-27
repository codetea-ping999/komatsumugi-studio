"""Bundle finished library items into one ZIP a game engine can import.

The pack holds copies in the folders and formats each engine reads, a
``manifest.json`` that says what every file is and under which model licence it
was made, and a short README. Nothing here starts or talks to an engine.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
import hashlib
import io
import json
from pathlib import Path
import re
import unicodedata
import wave
import zipfile
from typing import Any, Literal

from PIL import Image

from core.assets import Asset
from core.model3d import GlbError, extract_textures, read_container, write_container_bytes
from core.models import ModelManifest
from core.storage.json_files import utc_now

SCHEMA = "komatsumugi-game-pack/1"
Engine = Literal["unity", "unreal", "godot"]
ENGINE_NAMES: dict[str, str] = {
    "unity": "Unity",
    "unreal": "Unreal Engine",
    "godot": "Godot",
}
_AUDIO = frozenset({".wav", ".ogg", ".mp3"})
_IMAGES = frozenset({".png", ".jpg", ".jpeg"})
_DOCUMENTS = frozenset({".md", ".txt", ".json"})
#: File types each engine imports without a plugin of ours, by library media type.
_SUPPORTED: dict[str, dict[str, frozenset[str]]] = {
    "unity": {
        "image": _IMAGES,
        "audio": _AUDIO,
        "video": frozenset({".mp4"}),
        "3d": frozenset({".glb"}),
        "text": _DOCUMENTS,
    },
    "unreal": {
        "image": _IMAGES,
        "audio": frozenset({".wav"}),
        "video": frozenset({".mp4"}),
        "3d": frozenset({".glb"}),
        "text": _DOCUMENTS,
    },
    "godot": {
        "image": _IMAGES,
        "audio": _AUDIO,
        "video": frozenset(),  # Godot plays Ogg Theora only
        "3d": frozenset({".glb"}),
        "text": _DOCUMENTS,
    },
}
_FOLDERS = {
    "image": "Images",
    "audio": "Audio",
    "video": "Movies",
    "3d": "Models",
    "text": "Documents",
}
_TEXTURE_FOLDER = "Textures"
_COMPANION_ROLES = ("lod1", "lod2", "collision")
#: Unreal's usual name prefixes; its import dialogs and searches rely on them.
_UNREAL_PREFIX = {"image": "T_", "audio": "S_", "video": "MV_", "3d": "SM_", "text": ""}
_KIND_WORDS = {"image": "image", "audio": "sound", "video": "movie", "3d": "model", "text": "text"}
_ZIP_DATE_FLOOR = (1980, 1, 1, 0, 0, 0)

SkipReason = Literal["missing_file", "unsupported_format"]


@dataclass(frozen=True, slots=True)
class PackSummary:
    path: Path
    file_count: int
    asset_count: int
    size_bytes: int
    skipped: list[dict[str, str]] = field(default_factory=list)
    #: Titles of packed items whose model forbids commercial use.
    non_commercial: list[str] = field(default_factory=list)
    #: Titles of packed items whose terms the Studio does not know.
    unknown_terms: list[str] = field(default_factory=list)


def ascii_slug(text: str, *, limit: int = 32) -> str:
    """Lowercase ASCII words of ``text`` joined with underscores, or ``""``.

    Unreal refuses other characters in content names, and version control and
    build tools on Windows still stumble over them.
    """

    plain = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode("ascii")
    words = re.findall(r"[a-z0-9]+", plain.lower())
    slug = ""
    for word in words:
        candidate = f"{slug}_{word}" if slug else word
        if len(candidate) > limit:
            break
        slug = candidate
    return slug or (words[0][:limit] if words else "")


def _licence_entry(model_id: str, manifest: ModelManifest | None) -> dict[str, Any]:
    entry: dict[str, Any] = {
        "model_id": model_id,
        "model_name": manifest.display_name if manifest else model_id,
        "license_name": None,
        "license_url": None,
        "commercial_use": None,
    }
    if manifest is None:
        return entry
    if manifest.download is not None:
        entry["license_name"] = manifest.download.license_name
        entry["license_url"] = manifest.download.license_url
        entry["commercial_use"] = manifest.download.commercial_use
    elif "no-weights" in manifest.tags:
        # Computed by the Studio itself, so there is no model licence to follow.
        entry["license_name"] = "none (no AI model used)"
        entry["commercial_use"] = True
    return entry


def _licences(
    asset: Asset,
    find_asset: Callable[[str], Asset | None],
    find_manifest: Callable[[str], ModelManifest | None],
) -> tuple[list[dict[str, Any]], bool | None]:
    """Every model that shaped ``asset``, and whether commercial use is allowed.

    A 3D model made from a picture inherits the picture's terms, so the chain of
    inputs is followed. ``None`` means the Studio cannot tell.
    """

    entries: dict[str, dict[str, Any]] = {}
    seen: set[str] = set()
    current: Asset | None = asset
    complete = True
    while current is not None and current.id not in seen:
        seen.add(current.id)
        model_id = current.used_model_id
        params = current.metadata.get("params")
        params = params if isinstance(params, dict) else {}
        if model_id:
            entries.setdefault(model_id, _licence_entry(model_id, find_manifest(model_id)))
        else:
            complete = False
        if params.get("lora_path") or current.metadata.get("lora_path"):
            complete = False  # The LoRA has terms of its own that nobody recorded.
        input_id = params.get("input_asset_id")
        if not isinstance(input_id, str) or not input_id:
            break
        current = find_asset(input_id)
        complete = complete and current is not None
    verdicts = [entry["commercial_use"] for entry in entries.values()]
    if False in verdicts:
        return list(entries.values()), False
    if not complete or None in verdicts or not verdicts:
        return list(entries.values()), None
    return list(entries.values()), True


def _facts(asset: Asset, path: Path) -> dict[str, Any]:
    """Numbers an importer needs, read from the file itself."""

    try:
        if asset.media_type == "image":
            with Image.open(path) as image:
                return {"width": image.width, "height": image.height}
        if path.suffix.lower() == ".wav":
            with wave.open(str(path), "rb") as handle:
                rate = handle.getframerate()
                return {
                    "sample_rate": rate,
                    "channels": handle.getnchannels(),
                    "duration_seconds": round(handle.getnframes() / rate, 3) if rate else None,
                }
    except (OSError, ValueError, EOFError, wave.Error):
        return {}
    model3d = asset.metadata.get("model3d")
    if asset.media_type == "3d" and isinstance(model3d, dict):
        return {
            "dimensions_m": model3d.get("dimensions"),
            "triangle_count": model3d.get("triangle_count"),
        }
    return {}


def _flip_green(data: bytes) -> bytes:
    """Turn an OpenGL normal map (+Y) into the DirectX one (-Y) Unreal expects."""

    with Image.open(io.BytesIO(data)) as image:
        red, green, blue = image.convert("RGB").split()
        flipped = Image.merge("RGB", (red, green.point([255 - v for v in range(256)]), blue))
        buffer = io.BytesIO()
        flipped.save(buffer, format="PNG")
        return buffer.getvalue()


class _PackWriter:
    def __init__(self, archive: zipfile.ZipFile, root: str) -> None:
        self.archive = archive
        self.root = root
        self.files = 0

    def add(self, name: str, *, data: bytes | None = None, source: Path | None = None) -> str:
        """Store one file and return its SHA-256."""

        digest = hashlib.sha256()
        info = zipfile.ZipInfo(f"{self.root}/{name}", utc_now().timetuple()[:6])
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = 0o644 << 16
        with self.archive.open(info, "w", force_zip64=True) as target:
            if source is not None:
                with source.open("rb") as handle:
                    while chunk := handle.read(1024 * 1024):
                        digest.update(chunk)
                        target.write(chunk)
            else:
                digest.update(data or b"")
                target.write(data or b"")
        self.files += 1
        return digest.hexdigest()


def _add_textures(writer: _PackWriter, path: Path, stem: str, engine: str) -> list[dict[str, str]]:
    """Copy a GLB's own textures next to it for use on other objects."""

    try:
        textures = extract_textures(path)
    except (GlbError, OSError):
        return []
    added: list[dict[str, str]] = []
    slots: dict[str, int] = {}
    packed: dict[str, dict[str, str]] = {}
    for texture in textures:
        digest = hashlib.sha256(texture.data).hexdigest()
        if digest in packed and texture.slot != "Normal":
            # glTF packs occlusion, roughness and metalness into one image.
            added.append({**packed[digest], "slot": texture.slot})
            continue
        number = slots.get(texture.slot, 0) + 1
        slots[texture.slot] = number
        data, suffix = texture.data, texture.suffix
        if engine == "unreal" and texture.slot == "Normal":
            try:
                data, suffix = _flip_green(data), ".png"
            except (OSError, ValueError):
                continue
        order = f"_{number}" if number > 1 else ""
        name = f"{_TEXTURE_FOLDER}/{stem}_{texture.slot}{order}{suffix}"
        packed[digest] = {"file": name, "sha256": writer.add(name, data=data)}
        added.append({**packed[digest], "slot": texture.slot})
    return added


def _collision_for_godot(path: Path) -> bytes:
    """Rename the hull so Godot turns it into a collision body by itself."""

    document, binary = read_container(path)
    for node in document.get("nodes", []):
        if "mesh" in node:
            node["name"] = "Collision-convcolonly"
    return write_container_bytes(document, binary)


def _add_companions(
    writer: _PackWriter, asset: Asset, source: Path, stem: str, engine: str
) -> list[dict[str, Any]]:
    """Add the distance versions and collision shape made with a model."""

    companions = asset.metadata.get("companions")
    added: list[dict[str, Any]] = []
    for item in companions if isinstance(companions, list) else []:
        role = item.get("role") if isinstance(item, dict) else None
        if role not in _COMPANION_ROLES:
            continue
        if engine == "godot" and role != "collision":
            continue  # Godot makes its own distance versions on import.
        path = source.with_name(Path(str(item.get("file"))).name)
        if not path.is_file():
            continue
        name = f"{_FOLDERS['3d']}/{stem}_{role}{path.suffix.lower()}"
        try:
            if engine == "godot":
                digest = writer.add(name, data=_collision_for_godot(path))
            else:
                digest = writer.add(name, source=path)
        except GlbError:
            continue
        added.append(
            {
                "file": name,
                "sha256": digest,
                "role": role,
                "triangle_count": item.get("triangle_count"),
            }
        )
    return added


def build_game_pack(
    assets: Sequence[Asset],
    *,
    destination_dir: str | Path,
    name: str,
    engine: Engine,
    find_asset: Callable[[str], Asset | None],
    find_manifest: Callable[[str], ModelManifest | None],
) -> PackSummary:
    """Write one ZIP and return what went in and what did not.

    Raises ``ValueError`` when nothing can be packed; no file is left behind.
    """

    supported = _SUPPORTED[engine]
    root = ascii_slug(name) or "game_pack"
    destination = Path(destination_dir)
    destination.mkdir(parents=True, exist_ok=True)
    stamp = f"{utc_now().astimezone():%Y%m%d-%H%M%S}"
    path = destination / f"{root}_{engine}_{stamp}.zip"
    number = 2
    while path.exists():
        path = destination / f"{root}_{engine}_{stamp}-{number}.zip"
        number += 1

    entries: list[dict[str, Any]] = []
    skipped: list[dict[str, str]] = []
    non_commercial: list[str] = []
    unknown_terms: list[str] = []
    counters: dict[str, int] = {}
    partial = path.with_suffix(".zip.part")
    try:
        with zipfile.ZipFile(partial, "w") as archive:
            writer = _PackWriter(archive, root)
            for asset in assets:
                source = Path(asset.path)
                suffix = source.suffix.lower()
                reason: SkipReason | None = None
                if not source.is_file():
                    reason = "missing_file"
                elif suffix not in supported.get(asset.media_type, frozenset()):
                    reason = "unsupported_format"
                if reason is not None:
                    skipped.append(
                        {
                            "asset_id": asset.id,
                            "title": asset.title,
                            "format": suffix.lstrip("."),
                            "reason": reason,
                        }
                    )
                    continue
                kind = _KIND_WORDS[asset.media_type]
                counters[kind] = counters.get(kind, 0) + 1
                prefix = _UNREAL_PREFIX[asset.media_type] if engine == "unreal" else ""
                stem = "_".join(
                    part for part in (ascii_slug(asset.prompt) or kind, f"{counters[kind]:03d}")
                )
                if kind not in stem:
                    # Two kinds can share a prompt; the folder alone does not tell
                    # them apart in an engine's search box.
                    stem = f"{kind}_{stem}"
                file_name = f"{_FOLDERS[asset.media_type]}/{prefix}{stem}{suffix}"
                digest = writer.add(file_name, source=source)
                licences, commercial_use = _licences(asset, find_asset, find_manifest)
                if commercial_use is False:
                    non_commercial.append(asset.title)
                elif commercial_use is None:
                    unknown_terms.append(asset.title)
                entry: dict[str, Any] = {
                    "file": file_name,
                    "sha256": digest,
                    "media_type": asset.media_type,
                    "title": asset.title,
                    "prompt": asset.prompt,
                    "seed": asset.metadata.get("seed"),
                    "asset_id": asset.id,
                    "created_at": asset.created_at.isoformat(),
                    "tags": list(asset.tags),
                    **_facts(asset, source),
                    "models": licences,
                    "commercial_use": commercial_use,
                }
                if asset.media_type == "3d":
                    texture_prefix = "T_" if engine == "unreal" else ""
                    entry["textures"] = _add_textures(
                        writer, source, f"{texture_prefix}{stem}", engine
                    )
                    entry["companions"] = _add_companions(
                        writer, asset, source, f"{prefix}{stem}", engine
                    )
                entries.append(entry)
            if not entries:
                raise ValueError("Nothing to pack.")
            manifest = {
                "schema": SCHEMA,
                "name": name,
                "engine": engine,
                "created_at": utc_now().isoformat(),
                "units": {"length": "metre", "up_axis": "Y"},
                "files": entries,
                "skipped": skipped,
            }
            writer.add(
                "manifest.json",
                data=json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8"),
            )
            writer.add("README.md", data=_readme(name, engine, root, entries).encode("utf-8"))
            file_count = writer.files
        partial.replace(path)
    except BaseException:
        partial.unlink(missing_ok=True)
        raise
    return PackSummary(
        path=path,
        file_count=file_count,
        asset_count=len(entries),
        size_bytes=path.stat().st_size,
        skipped=skipped,
        non_commercial=non_commercial,
        unknown_terms=unknown_terms,
    )


def _readme(name: str, engine: str, root: str, entries: list[dict[str, Any]]) -> str:
    kinds = {entry["media_type"] for entry in entries}
    has_textures = any(entry.get("textures") for entry in entries)
    roles = {item["role"] for entry in entries for item in entry.get("companions", [])}
    steps: list[str]
    if engine == "unity":
        steps = [f"展開した `{root}` フォルダを、Unity プロジェクトの `Assets` に入れます。"]
        if "3d" in kinds:
            steps.append(
                "GLB を読むには、Package Manager の「Install package by name」で "
                "`com.unity.cloud.gltfast`（Unity glTFast）を入れておきます。"
            )
        if "image" in kinds:
            steps.append(
                "2D で使う画像は、Inspector の Texture Type を `Sprite (2D and UI)` にします。"
            )
        if has_textures:
            steps.append("`Textures` の Normal は、Texture Type を `Normal map` にします。")
    elif engine == "unreal":
        steps = [
            f"Content Browser を開き、`{root}` フォルダの中身をドラッグして取り込みます。"
            "`manifest.json` と `README.md` は取り込みません。"
        ]
        if "3d" in kinds:
            steps.append("GLB は Unreal Engine 5 の標準の取り込み（Interchange）で読めます。")
        if "video" in kinds:
            steps.append(
                "動画は取り込まず、プロジェクトの `Content/Movies` に置いて、"
                "File Media Source から指定します。"
            )
        if has_textures:
            steps.append("`Textures` の Normal は、Unreal 用（DirectX 形式）に変換してあります。")
    else:
        steps = [
            f"展開した `{root}` フォルダを、Godot 4 のプロジェクトのフォルダに入れます。"
            "エディタに戻ると自動で取り込まれます。"
        ]
    if roles & {"lod1", "lod2"}:
        steps.append(
            "`_lod1` と `_lod2` は、遠くで使う軽い形です。"
            + (
                "`LOD Group` に、元の形、`_lod1`、`_lod2` の順で入れます。"
                if engine == "unity"
                else "元の Static Mesh の LOD 1 と LOD 2 に読み込みます。"
            )
        )
    if "collision" in roles:
        steps.append(
            "`_collision` は当たり判定用の形です。"
            + {
                "unity": "`Mesh Collider` の Mesh に指定し、`Convex` を入れます。",
                "unreal": "元の Static Mesh の `Complex Collision Mesh` に指定します。",
                "godot": "シーンに置くと、見えない当たり判定（StaticBody3D）になります。",
            }[engine]
        )
    if has_textures:
        steps.append(
            "`Textures` は GLB に入っているものの写しで、ほかの物にも貼れます。"
            "MetallicRoughness は、赤が影、緑が粗さ、青が金属の強さです。"
        )
    lines = [f"# {name}", "", f"{ENGINE_NAMES[engine]} 向けにまとめた素材です。"]
    lines += ["", "## 使い方", ""]
    lines += [f"{number}. {step}" for number, step in enumerate(steps, start=1)]
    lines += [
        "",
        "長さの単位はメートルです。各ファイルの元の指示文とシードは `manifest.json` にあります。",
    ]
    lines += ["", "## 利用条件", ""]
    labels = {True: "可", False: "**不可**", None: "要確認"}
    lines += ["| ファイル | モデル | ライセンス | 商用利用 |", "| --- | --- | --- | --- |"]
    for entry in entries:
        models = " / ".join(str(model["model_name"]) for model in entry["models"]) or "不明"
        names = " / ".join(str(model["license_name"] or "不明") for model in entry["models"])
        cells = (entry["file"], models, names or "不明", labels[entry["commercial_use"]])
        lines.append("| " + " | ".join(cell.replace("|", "\\|") for cell in cells) + " |")
    lines += [
        "",
        "「要確認」は、スタジオがモデルや LoRA の条件を記録していないものです。"
        "公開や販売の前に、配布元で確かめてください。",
        "",
    ]
    return "\n".join(lines)


__all__ = ["ENGINE_NAMES", "Engine", "PackSummary", "SCHEMA", "ascii_slug", "build_game_pack"]
