#!/usr/bin/env python3
"""Studio の更新・引っ越し・アンインストール。

    ./venv/bin/python scripts/manage_studio.py check
    ./venv/bin/python scripts/manage_studio.py update
    ./venv/bin/python scripts/manage_studio.py import <別の Studio フォルダ>
    ./venv/bin/python scripts/manage_studio.py pack <保存先フォルダ>
    ./venv/bin/python scripts/manage_studio.py uninstall

`uninstall` は Studio の venv が壊れていても、ただの python3 で動きます。
"""

from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Sequence
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

# core.studio.transfer needs the venv, so it is imported only by the commands using it.
from core.storage.ownership import DataDirectoryInUseError, hold_if_present  # noqa: E402
from core.studio import uninstall as uninstaller, update as updater  # noqa: E402
from core.studio.layout import StudioLayout, StudioManageError, studio_layout  # noqa: E402

MESSAGES = {
    "invalid_source": "フォルダが見つかりません。絶対パスで指定してください。",
    "not_a_studio": "Studio のフォルダではないため、止めました。",
    "no_works": "このフォルダには作品の記録（data/jobs.db）がありません。",
    "same_studio": "いま使っている Studio と同じ保存先です。別の Studio を指定してください。",
    "newer_version": (
        "新しい版で作った作品は、古い版には取り込めません。"
        "先にこの Studio を更新してください。"
    ),
    "source_running": "取り込み元の Studio が動いています。止めてから、もう一度実行してください。",
    "studio_running": "Studio が動いています。止めてから、もう一度実行してください。",
    "unsupported_layout": (
        "保存先の設定（.env）がこの機能の対象外です。"
        "手順書の手作業の方法を使ってください。"
    ),
    "unreadable_database": "作品の記録（jobs.db）を読めませんでした。",
    "insufficient_space": "空き容量が足りません。",
    "invalid_destination": (
        "保存先に使えないフォルダです。"
        "Studio の外にある既存のフォルダを指定してください。"
    ),
    "settings_failed": "作品は取り込みましたが、設定（.env）を書き込めませんでした。",
    "update_unreachable": "GitHub に接続できず、新しい版を確認できませんでした。",
    "update_failed": "新しい版を用意できませんでした。",
    "checksum_mismatch": (
        "ダウンロードしたファイルが配布元の記録と一致しないため、"
        "使わずに消しました。"
    ),
    "folder_exists": "新しい版のフォルダがすでにあります。",
    "python_too_old": (
        "この Python では安全に展開できません。"
        "Python 3.12 の新しい版で実行してください。"
    ),
    "python_unsupported": "Python 3.10〜3.14 で実行してください（推奨は 3.12）。",
    "environment_failed": "Python 環境の準備に失敗しました。",
    "git_checkout": (
        "git で取得したフォルダです。更新は git pull、"
        "削除は中身を確かめて手で行ってください。"
    ),
    "python_inside": (
        "Studio の外にある Python で実行してください（"
        "例: py scripts\\manage_studio.py uninstall）。"
    ),
    "keep_failed": "作品を取り分けられなかったため、何も消していません。",
}


def _size(value: int) -> str:
    return f"{value / 2**30:.1f} GB" if value >= 2**30 / 10 else f"{value / 2**20:.1f} MB"


def _confirm(question: str, assume_yes: bool) -> bool:
    if assume_yes:
        return True
    try:
        return input(f"{question} [y/N] ").strip().lower() in {"y", "yes"}
    except EOFError:
        return False


class _Printer:
    """進み具合を 1 割ごとに表示する。"""

    LABELS = {"files": "ファイル", "records": "作品の記録", "models": "モデル"}

    def __init__(self) -> None:
        self._last: tuple[str, int] | None = None

    def __call__(self, step: str, done: int, total: int) -> None:
        tenth = done * 10 // total if total else 10
        if (step, tenth) != self._last:
            self._last = (step, tenth)
            print(f"  {self.LABELS.get(step, step)}: {tenth * 10}%", flush=True)


def _require_stopped(layout: StudioLayout) -> None:
    try:
        with hold_if_present(layout.data_dir):
            pass
    except DataDirectoryInUseError as exc:
        raise StudioManageError("studio_running", str(exc)) from exc


def _manifests() -> list:
    from core.models import ModelRegistry

    return ModelRegistry(ROOT / "models" / "manifests").list_all()


def command_check(_args: argparse.Namespace) -> int:
    from core.version import get_version

    release = updater.latest_release()
    if updater.is_newer(release, get_version()):
        print(f"新しい版があります: v{release.version}（いまは v{get_version()}）")
        print(release.page_url)
    else:
        print(f"いまの v{get_version()} が最新です。")
    return 0


def command_update(args: argparse.Namespace) -> int:
    from core.version import get_version

    if (ROOT / ".git").exists():
        raise StudioManageError("git_checkout", str(ROOT))
    layout = studio_layout(ROOT)
    _require_stopped(layout)
    release = updater.latest_release()
    if not updater.is_newer(release, get_version()):
        print(f"いまの v{get_version()} が最新です。")
        return 0

    new_root = ROOT.parent / release.folder_name
    print(f"v{get_version()} から v{release.version} に更新します。")
    print(f"  新しいフォルダ: {new_root}")
    print(f"  いまのフォルダ: {ROOT}（消さずに残します）")
    print("  作品と設定は、新しいフォルダへコピーします。")
    if not _confirm("始めますか？", args.yes):
        print("何も変えていません。")
        return 1

    with tempfile.TemporaryDirectory(prefix="studio-update-") as folder:
        print("ダウンロードして照合しています…", flush=True)
        archive = updater.download_release(release, Path(folder))
        updater.extract_release(archive, release, ROOT.parent)
    try:
        print("Python 環境を用意しています（数分かかります）…", flush=True)
        updater.create_environment(new_root)
    except BaseException:
        shutil.rmtree(new_root, ignore_errors=True)
        raise

    command = [
        str(updater.venv_python(new_root)),
        "scripts/manage_studio.py",
        "import",
        str(ROOT),
        "--yes",
    ]
    if not args.skip_models:
        command.append("--with-models")
    if (layout.data_dir / layout.db_name).is_file():
        if subprocess.run(command, cwd=new_root, check=False).returncode != 0:  # noqa: S603
            print("新しい版は用意できましたが、作品の取り込みが終わっていません。", file=sys.stderr)
            print(f"  もう一度: cd '{new_root}' && {' '.join(command[1:3])} …", file=sys.stderr)
            print("  いまのフォルダの作品はそのままです。", file=sys.stderr)
            return 1
    print(f"\n更新できました。これからは新しいフォルダで起動してください:\n  cd '{new_root}'")
    print("  ./scripts/run_studio.sh")
    print("前のフォルダは、作品がそろっていることを確かめてから消してください。")
    return 0


def command_import(args: argparse.Namespace) -> int:
    from core.studio.transfer import import_studio, plan_import

    target = studio_layout(ROOT)
    _require_stopped(target)
    source = args.source.expanduser().resolve()
    manifests = _manifests()
    plan = plan_import(source, target, manifests)
    print(f"取り込み元: {plan.source.root}（v{plan.source.version or '不明'}）")
    print(f"  作品 {plan.works} 件（まだ無いもの {plan.new_works} 件）、"
          f"プロジェクト {plan.projects} 件、物語 {plan.stories} 件")
    print(f"  コピーする量: {_size(plan.copy_bytes)}（空き {_size(plan.free_bytes)}）")
    if plan.missing_files:
        print(f"  元のファイルがすでに無い作品: {plan.missing_files} 件")
    if plan.unfinished_jobs:
        print(f"  終わっていない生成 {plan.unfinished_jobs} 件は取り込みません。")
    if plan.unsafe_records:
        print(f"  取り込めない記録 {plan.unsafe_records} 件は外します"
              "（保存先の外を指すものや、中身がそろわないもの）。")
    if plan.models:
        names = "、".join(move.manifest.display_name for move in plan.models)
        size = _size(sum(move.size_bytes for move in plan.models))
        print(f"  モデル: {names}（{size}）" + ("" if args.with_models else
              " → コピーしません。コピーするには --with-models を付けます。"))
    if not args.skip_settings:
        if plan.settings.carried:
            print(f"  引き継ぐ設定: {', '.join(sorted(plan.settings.carried))}")
        if plan.settings.kept:
            print(f"  こちらの値を残す設定: {', '.join(plan.settings.kept)}")
        if plan.settings.skipped:
            print("  引き継がない設定（必要なら .env に書いてください）: "
                  f"{', '.join(plan.settings.skipped)}")
    if not _confirm("取り込みますか？", args.yes):
        print("何も変えていません。")
        return 1

    with hold_if_present(target.data_dir):
        result = import_studio(
            source,
            target,
            manifests,
            include_settings=not args.skip_settings,
            include_models=args.with_models,
            progress=_Printer(),
        )
    print(f"作品 {result.works_added} 件を取り込みました。取り込み元は変えていません。")
    if result.unreadable_jobs:
        print(f"  読めない生成の記録 {result.unreadable_jobs} 件は取り込んでいません。")
    if result.settings_backup:
        print(f"  前の設定: {result.settings_backup}")
    for model_id, reason in result.models_failed.items():
        print(f"  モデル {model_id} はコピーできませんでした: {reason}")
    return 0


def command_pack(args: argparse.Namespace) -> int:
    from core.studio.transfer import pack_studio

    folder = pack_studio(
        studio_layout(ROOT),
        args.destination.expanduser().resolve(),
        _manifests(),
        include_models=args.with_models,
        progress=_Printer(),
    )
    print(f"引っ越し用のフォルダを作りました: {folder}")
    print("フォルダごと別の PC に移し、そちらの Studio で取り込んでください。")
    print("API キーやパスワードの設定は入れていません。")
    return 0


def command_uninstall(args: argparse.Namespace) -> int:
    layout = studio_layout(ROOT)
    _require_stopped(layout)
    plan = uninstaller.plan_uninstall(layout)
    keep = not args.delete_works
    print(f"Studio を削除します: {ROOT}")
    if keep:
        print(f"  作品と設定（{_size(plan.works_bytes)}）は隣の新しいフォルダに残します。")
    else:
        print(f"  作品と設定（{_size(plan.works_bytes)}）も消します。元に戻せません。")
    if keep and args.keep_models:
        print(f"  モデル（{_size(plan.models_bytes)}）も残します。")
    else:
        print(f"  モデル（{_size(plan.models_bytes)}）は、自分で置いたものも含めて消します。"
              "残すには --keep-models を付けます。")
    if plan.left:
        print(f"  Studio のものではないため残す: {', '.join(plan.left)}")
    for path in plan.outside:
        print(f"  Studio の外にあるため残す: {path}")
    if args.delete_works:
        # --yes does not skip this: works cannot be made again.
        try:
            typed = input(f"作品も消すには、フォルダ名「{ROOT.name}」を入力してください: ").strip()
        except EOFError:
            typed = ""
        confirmed = typed == ROOT.name
    else:
        confirmed = _confirm("削除しますか？", args.yes)
    if not confirmed:
        print("何も消していません。")
        return 1

    result = uninstaller.uninstall_studio(plan, keep_works=keep, keep_models=args.keep_models)
    if result.kept_in:
        print(f"作品を残した場所: {result.kept_in}")
        print("もう一度使うときは、新しい Studio の「準備」画面でこのフォルダを取り込めます。")
    if result.failed:
        print(f"消せなかったもの: {', '.join(result.failed)}", file=sys.stderr)
        return 1
    print("Studio を削除しました。" if result.folder_removed
          else f"Studio を削除しました。ほかのファイルがあるため、フォルダは残しています: {ROOT}")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Studio の更新・引っ越し・アンインストール")
    commands = parser.add_subparsers(dest="command", required=True)

    commands.add_parser("check", help="新しい版があるか確かめる").set_defaults(run=command_check)

    update = commands.add_parser("update", help="新しい版を隣のフォルダに用意し、作品を移す")
    update.add_argument("--yes", action="store_true", help="確認せずに進める")
    update.add_argument("--skip-models", action="store_true", help="モデルをコピーしない")
    update.set_defaults(run=command_update)

    importer = commands.add_parser("import", help="別の Studio から作品と設定を取り込む")
    importer.add_argument("source", type=Path, help="Studio フォルダか、引っ越し用のフォルダ")
    importer.add_argument("--yes", action="store_true", help="確認せずに進める")
    importer.add_argument("--with-models", action="store_true", help="モデルもコピーする")
    importer.add_argument("--skip-settings", action="store_true", help="設定を引き継がない")
    importer.set_defaults(run=command_import)

    pack = commands.add_parser("pack", help="別の PC に移すためのフォルダを作る")
    pack.add_argument("destination", type=Path, help="作る場所（Studio の外）")
    pack.add_argument("--with-models", action="store_true", help="モデルも入れる")
    pack.set_defaults(run=command_pack)

    uninstall = commands.add_parser("uninstall", help="Studio を削除する（作品は残す）")
    uninstall.add_argument("--yes", action="store_true", help="作品を残す場合の確認を省く")
    uninstall.add_argument("--keep-models", action="store_true", help="モデルも残す")
    uninstall.add_argument("--delete-works", action="store_true", help="作品も消す")
    uninstall.set_defaults(run=command_uninstall)
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        return args.run(args)
    except StudioManageError as exc:
        print(MESSAGES.get(exc.code, "止めました。"), file=sys.stderr)
        print(f"  {exc}", file=sys.stderr)
    except KeyboardInterrupt:
        print("\n中断しました。", file=sys.stderr)
    except OSError as exc:
        print(f"ファイルを扱えませんでした: {exc}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
