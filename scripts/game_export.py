#!/usr/bin/env python3
"""スタジオの作品を、Unity・Unreal Engine・Godot のプロジェクトに入れます。

スタジオを起動したまま使います。追加のインストールは要りません。

  python3 scripts/game_export.py --list
  python3 scripts/game_export.py --project 森の冒険 --into ~/MyGame

エンジンは --into のフォルダから見分けます。2 回目からは同じ場所を更新します。
自分で直した素材は上書きせず、何も削除しません（README.md と manifest.json は作り直します）。
"""

from __future__ import annotations

import argparse
from collections.abc import Sequence
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import sys
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import ProxyHandler, Request, build_opener
import zipfile

ROOT = Path(__file__).resolve().parents[1]
ENGINE_NAMES = {"unity": "Unity", "unreal": "Unreal Engine", "godot": "Godot"}
#: Where a pack goes inside each engine's project. Unity and Godot import from
#: there by themselves; Unreal only imports what its editor is told to.
_PLACES = {
    "unity": ("Assets", "KomatsumugiStudio"),
    "unreal": ("KomatsumugiStudio",),
    "godot": ("komatsumugi_studio",),
}
_LOOPBACK = frozenset({"127.0.0.1", "localhost", "::1"})
_TIMEOUT_SECONDS = 600


class ExportError(Exception):
    """Something the person can fix; shown without a traceback."""


def detect_engine(folder: Path) -> str | None:
    if (folder / "project.godot").is_file():
        return "godot"
    if any(folder.glob("*.uproject")):
        return "unreal"
    if (folder / "Assets").is_dir() and (folder / "ProjectSettings").is_dir():
        return "unity"
    return None


def _default_url() -> str:
    """The API address from the environment, or from the port in the root .env."""

    port = os.environ.get("API_PORT", "")
    env_file = ROOT / ".env"
    if not port and env_file.is_file():
        for line in env_file.read_text(encoding="utf-8", errors="replace").splitlines():
            key, _, value = line.partition("=")
            if key.strip() == "API_PORT":
                port = value.split("#")[0].strip().strip("\"'")
    return f"http://127.0.0.1:{port or 8000}"


def _call(base_url: str, path: str, body: dict[str, Any] | None = None) -> Any:
    request = Request(
        base_url + path,
        data=None if body is None else json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    try:
        # No proxy: the address is this computer.
        with build_opener(ProxyHandler({})).open(request, timeout=_TIMEOUT_SECONDS) as response:
            return json.load(response)
    except HTTPError as exc:
        try:
            detail = json.load(exc).get("detail")
        except (ValueError, AttributeError):
            detail = None
        code = detail.get("code") if isinstance(detail, dict) else None
        if code == "game_pack_empty":
            raise ExportError("このエンジンで使える作品がありませんでした。") from exc
        if code == "game_pack_too_large":
            raise ExportError(
                "一度に入れられるのは 500 件までです。--asset で作品を選んでください。"
            ) from exc
        if exc.code == 404 and body is not None and detail == "Not Found":
            raise ExportError(
                "起動中のスタジオに、ゲーム用の書き出しがありません。新しい版で起動してください。"
            ) from exc
        raise ExportError(f"スタジオがエラーを返しました（{exc.code}）: {detail}") from exc
    except (URLError, OSError, ValueError) as exc:
        raise ExportError(
            f"スタジオにつながりません（{base_url}）。スタジオを起動してから、もう一度実行してください。"
        ) from exc


def _find_project(projects: list[dict[str, Any]], wanted: str) -> dict[str, Any]:
    matches = [item for item in projects if wanted in (item["id"], item["name"])]
    if len(matches) == 1:
        return matches[0]
    if matches:
        ids = "\n".join(f"  {item['id']}（{item['asset_count']} 件）" for item in matches)
        raise ExportError(f"「{wanted}」が {len(matches)} つあります。ID を使ってください。\n{ids}")
    raise ExportError(f"「{wanted}」というプロジェクトはありません。--list で確かめてください。")


def _digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _known_files(manifest: dict[str, Any]) -> dict[str, str]:
    """Every library file a manifest lists, with the hash it was written with."""

    known: dict[str, str] = {}
    for entry in manifest.get("files", []):
        for item in (entry, *entry.get("textures", []), *entry.get("companions", [])):
            known[str(item.get("file"))] = str(item.get("sha256"))
    return known


def _read_old_manifest(folder: Path) -> dict[str, Any] | None:
    try:
        manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(manifest, dict) or not str(manifest.get("schema", "")).startswith(
        "komatsumugi-game-pack/"
    ):
        return None
    return manifest


def place_pack(pack: Path, parent: Path, folder_name: str | None) -> dict[str, Any]:
    """Unpack into ``parent``, leaving alone anything the person changed."""

    with zipfile.ZipFile(pack) as archive:
        names = [name for name in archive.namelist() if not name.endswith("/")]
        roots = {PurePosixPath(name).parts[0] for name in names}
        if len(roots) != 1:
            raise ExportError("ZIP の形が想定と違います。")
        root = roots.pop()
        for name in names:
            parts = PurePosixPath(name).parts
            if name.startswith("/") or "\\" in name or ":" in name or ".." in parts:
                raise ExportError("ZIP の中に、フォルダの外を指す名前があります。")
        manifest = json.loads(archive.read(f"{root}/manifest.json"))
        folder = parent / (folder_name or root)
        old = _read_old_manifest(folder)
        if folder.exists() and any(folder.iterdir()):
            if old is None:
                raise ExportError(
                    f"{folder} には、スタジオが作ったものではないファイルがあります。"
                    "--folder で別の名前を付けてください。"
                )
            if old.get("name") != manifest.get("name"):
                raise ExportError(
                    f"{folder} には「{old.get('name')}」が入っています。"
                    "--folder で別の名前を付けてください。"
                )
            owners = {item.get("file"): item.get("asset_id") for item in old.get("files", [])}
            for item in manifest["files"]:
                if owners.get(item["file"], item["asset_id"]) != item["asset_id"]:
                    # Scenes already point at this name, so a different work
                    # must not slip in behind it.
                    raise ExportError(
                        f"{item['file']} が前と違う作品になるので、止めました。"
                        "--folder で新しいフォルダに入れてください。"
                    )
        known = _known_files(old or {})
        new = _known_files(manifest)
        written, same, kept = 0, 0, []
        for name in names:
            relative = PurePosixPath(name).relative_to(root).as_posix()
            data = archive.read(name)
            target = folder / relative
            if target.is_file():
                current = _digest(target.read_bytes())
                if current == _digest(data):
                    same += 1
                    continue
                if relative in new and current != known.get(relative):
                    kept.append(relative)
                    continue
            target.parent.mkdir(parents=True, exist_ok=True)
            partial = target.with_name(target.name + ".part")
            partial.write_bytes(data)
            partial.replace(target)
            # Its date changes every time, which is not news to anyone.
            written += relative != "manifest.json"
    leftover = sorted(name for name in known if name not in new and (folder / name).is_file())
    return {"folder": folder, "written": written, "same": same, "kept": kept, "leftover": leftover}


def _print_list(title: str, items: Sequence[str]) -> None:
    if not items:
        return
    print(f"\n{title}")
    for item in items[:20]:
        print(f"  - {item}")
    if len(items) > 20:
        print(f"  ほか {len(items) - 20} 件")


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--list", action="store_true", help="プロジェクトの一覧を出します")
    scope = parser.add_mutually_exclusive_group()
    scope.add_argument("--project", help="入れるプロジェクトの名前か ID")
    scope.add_argument("--asset", action="append", metavar="ID", help="作品の ID（何度でも）")
    parser.add_argument("--into", type=Path, metavar="フォルダ", help="ゲームのフォルダ")
    parser.add_argument("--folder", help="ゲームの中に作るフォルダの名前")
    parser.add_argument("--url", help="スタジオの API（既定は .env の API_PORT）")
    return parser


def run(args: argparse.Namespace) -> None:
    base_url = (args.url or _default_url()).rstrip("/")
    parsed = urlparse(base_url)
    if parsed.scheme != "http" or (parsed.hostname or "") not in _LOOPBACK:
        raise ExportError("--url には、このパソコンの http の番地（127.0.0.1）だけを指定できます。")
    if args.folder and (args.folder in {".", ".."} or any(mark in args.folder for mark in "/\\:")):
        raise ExportError("--folder には、フォルダの名前だけを書いてください。")

    if args.list or not (args.project or args.asset):
        projects = _call(base_url, "/projects")
        if not projects:
            print("プロジェクトはまだありません。")
        for item in projects:
            print(f"{item['name']}（{item['asset_count']} 件）  {item['id']}")
        if not args.list:
            print("\n--project に名前を、--into にゲームのフォルダを指定してください。")
        return

    if args.into is None:
        raise ExportError("--into に、ゲームのプロジェクトのフォルダを指定してください。")
    game = args.into.expanduser().resolve()
    if not game.is_dir():
        raise ExportError(f"フォルダがありません: {game}")
    detected = detect_engine(game)
    if detected is None:
        raise ExportError(
            f"{game} は、Unity・Unreal Engine・Godot のプロジェクトに見えません。"
            "project.godot、.uproject、Assets のどれかがあるフォルダを指定してください。"
        )

    body: dict[str, Any] = {"engine": detected}
    if args.project:
        project = _find_project(_call(base_url, "/projects"), args.project)
        body |= {"project_id": project["id"], "name": project["name"]}
    else:
        body |= {"asset_ids": args.asset, "name": args.folder or "Game pack"}
    result = _call(base_url, "/game-packs", body)
    pack = Path(result["pack_path"])
    if not pack.is_file():
        raise ExportError(f"書き出した ZIP が見つかりません: {pack}")
    placed = place_pack(pack, game.joinpath(*_PLACES[detected]), args.folder)

    print(f"✓ {ENGINE_NAMES[detected]} のプロジェクトに {result['asset_count']} 件を入れました。")
    print(f"  {placed['folder']}")
    print(f"  書き込み {placed['written']}、変更なし {placed['same']}")
    if detected == "unreal":
        print("  Unreal は自動で取り込みません。Content Browser へ中身をドラッグします。")
    elif detected == "unity" and (placed["folder"] / "Models").is_dir():
        print("  GLB を読むには、Unity に glTFast（com.unity.cloud.gltfast）を入れておきます。")
    print("  詳しい使い方は、フォルダの中の README.md にあります。")
    _print_list("! 商用利用できないモデルの作品:", result["non_commercial"])
    _print_list("利用条件の確認が要る作品:", result["unknown_terms"])
    reasons = {"missing_file": "ファイルが無い", "unsupported_format": "読めない形式"}
    _print_list(
        "入らなかった作品:",
        [
            f"{item['title']}.{item['format']}（{reasons.get(item['reason'], item['reason'])}）"
            for item in result["skipped"]
        ],
    )
    _print_list("自分で直したファイルなので、上書きしませんでした:", placed["kept"])
    _print_list("今回の書き出しには無い、前のファイル（残してあります）:", placed["leftover"])


def main(argv: Sequence[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        # A Windows console may not be UTF-8; never fail over a character.
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is not None:
            reconfigure(errors="replace")
    try:
        run(_parser().parse_args(argv))
    except ExportError as exc:
        print(f"! {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
