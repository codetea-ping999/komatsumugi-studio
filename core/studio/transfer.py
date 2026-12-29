"""Move works and settings between Studio folders.

``import_studio`` reads another Studio (an older version, or a folder packed on
another computer) and adds its works to this one. The source is only ever read.
Existing records are never overwritten, so an import can be repeated. When
something fails part-way, every file the import created is removed again; the
job rows go in last, in one transaction.

``pack_studio`` writes the works of this Studio into one folder that can be
carried to another computer and imported there.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import sqlite3
import tempfile
import time
from collections.abc import Callable, Iterator
from contextlib import closing
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from core.assets import _stable_asset_id
from core.jobs.statuses import TERMINAL_JOB_STATUSES
from core.model_install import (
    ModelInstallError,
    install_from_local_folder,
    local_install_destination,
    locate_model_root,
    occupied_entries,
)
from core.models.manifest import ModelManifest
from core.storage.json_files import copy_file_atomic, write_json_atomic
from core.storage.ownership import DataDirectoryInUseError, hold_if_present
from core.storage.repositories.job_repository import JobRepository
from core.studio.layout import (
    BUNDLE_SETTINGS,
    StudioLayout,
    StudioManageError,
    read_env,
    source_layout,
    split_recorded_path,
    version_key,
    write_bundle_file,
)

_SPACE_MARGIN_BYTES = 256 * 1024 * 1024
_ASSET_ID = re.compile(r"asset_[0-9a-f]{24}")
#: What the Studio writes next to its database and below its outputs folder. Only
#: these are copied: ``.env`` may point either one at a folder shared with other files.
_DATA_ENTRIES = (
    "assets", "auto_tag_rules.json", "batches", "bible", "continuity", "feedback", "projects",
    "stories",
)
_OUTPUT_FOLDERS = ("audio", "exports", "images", "models3d", "text", "videos")
#: Settings that open the API to the network, or let it contact others, are decided
#: per computer.
_NETWORK_SETTINGS = frozenset({"API_HOST", "API_ALLOWED_HOSTS", "QUALITY_SEMANTIC_LOCAL_ONLY"})
#: Read by the Studio but not listed in ``.env.example``.
_UNLISTED_SETTINGS = frozenset({"VOICEVOX_BASE_URL"})
#: The start scripts ``source`` the ``.env``, so a value must mean itself to a shell.
_LITERAL_VALUE = re.compile(r"[A-Za-z0-9_./:,@%+=-]*")
_LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
_SECRET_NAME = re.compile(r"KEY|TOKEN|SECRET|PASSWORD")
#: v1.0's helper script put a different kind of model into these folders.
_WRONG_MODEL_BEFORE_1_1 = frozenset({"anime-sdxl"})

Progress = Callable[[str, int, int], None]


def _no_progress(_step: str, _done: int, _total: int) -> None:
    return None


def _never_cancelled() -> bool:
    return False


@dataclass(frozen=True)
class ModelMove:
    manifest: ModelManifest
    source: Path
    size_bytes: int


@dataclass(frozen=True)
class SettingsPlan:
    #: name -> value as written in the source file.
    carried: dict[str, str]
    #: Names that differ but were set by the user here, so this Studio's value stays.
    kept: tuple[str, ...]
    #: Names that depend on the computer (folders, network exposure).
    skipped: tuple[str, ...]


@dataclass(frozen=True)
class ImportPlan:
    source: StudioLayout
    works: int
    new_works: int
    projects: int
    stories: int
    unfinished_jobs: int
    missing_files: int
    copy_bytes: int
    loras: int
    models: tuple[ModelMove, ...]
    settings: SettingsPlan
    free_bytes: int


@dataclass
class ImportResult:
    works_added: int = 0
    jobs_added: int = 0
    files_added: int = 0
    unfinished_jobs: int = 0
    unreadable_jobs: int = 0
    settings_applied: tuple[str, ...] = ()
    settings_backup: Path | None = None
    models_added: list[str] = field(default_factory=list)
    #: model id -> reason
    models_failed: dict[str, str] = field(default_factory=dict)


def _files(root: Path) -> Iterator[Path]:
    """Relative paths of regular files; hidden files and links are left alone."""

    for folder, subfolders, names in os.walk(root, followlinks=False):
        subfolders[:] = sorted(name for name in subfolders if not name.startswith("."))
        for name in sorted(names):
            path = Path(folder) / name
            if name.startswith(".") or name.endswith(".tmp") or path.is_symlink():
                continue
            if path.is_file():
                yield path.relative_to(root)


def _data_files(layout: StudioLayout) -> Iterator[Path]:
    for name in _DATA_ENTRIES:
        entry = layout.data_dir / name
        if entry.is_file():
            yield Path(name)
        for relative in _files(entry):
            yield Path(name) / relative


def _output_files(layout: StudioLayout) -> Iterator[Path]:
    for name in sorted({*_OUTPUT_FOLDERS, layout.image_folder}):
        for relative in _files(layout.outputs_dir / name):
            yield Path(name) / relative


def _is_inside(path: Path, parent: Path) -> bool:
    try:
        path.resolve().relative_to(parent.resolve())
    except ValueError:
        return False
    return True


def _read_job_rows(layout: StudioLayout) -> tuple[list[dict[str, Any]], JobRepository, Any]:
    """Job rows of the source, read from a temporary copy brought to this schema.

    Opening an SQLite file in WAL mode writes next to it, so the source database
    itself is never opened.
    """

    temporary = tempfile.TemporaryDirectory(prefix="studio-import-")
    try:
        for suffix in ("", "-wal"):
            source = layout.data_dir / f"{layout.db_name}{suffix}"
            if source.is_file():
                shutil.copyfile(source, Path(temporary.name) / f"jobs.db{suffix}")
        repository = JobRepository(Path(temporary.name) / "jobs.db")
        return repository.raw_rows(), repository, temporary
    except sqlite3.DatabaseError as exc:
        temporary.cleanup()
        raise StudioManageError(
            "unreadable_database", f"The job database cannot be read: {exc}"
        ) from exc
    except BaseException:
        temporary.cleanup()
        raise


class _Rewriter:
    """Points records at this Studio's outputs folder.

    Asset ids are derived from the job id and the output path, so a path that
    changes (another separator, another folder) changes the id too; every
    mention of the old id is replaced with the new one.
    """

    def __init__(self, source: StudioLayout, target: StudioLayout) -> None:
        self._prefixes = source.recorded_prefixes
        self._target = target.recorded_prefixes[0]
        self._ids: dict[str, str] = {}

    def path(self, value: str) -> str:
        parts = split_recorded_path(value, self._prefixes)
        return value if parts is None else str(Path(self._target, *parts))

    def learn_ids(self, job_id: str, outputs: object) -> None:
        if not isinstance(outputs, list):
            return
        for output in outputs:
            if isinstance(output, str) and self.path(output) != output:
                self._ids[_stable_asset_id(job_id, output)] = _stable_asset_id(
                    job_id, self.path(output)
                )

    def text(self, value: str) -> str:
        if not self._ids:
            return value
        return _ASSET_ID.sub(lambda match: self._ids.get(match[0], match[0]), value)

    def value(self, value: Any) -> Any:
        if isinstance(value, str):
            return self.text(self.path(value))
        if isinstance(value, list):
            return [self.value(item) for item in value]
        if isinstance(value, dict):
            return {self.text(key): self.value(item) for key, item in value.items()}
        return value


def _job_outputs(row: dict[str, Any]) -> object:
    try:
        result = json.loads(row["result_json"] or "null")
    except (TypeError, ValueError):
        return None
    return result.get("outputs") if isinstance(result, dict) else None


def _unquoted(value: str) -> str:
    """``value`` without its quotes or trailing comment; unchanged when it is neither."""

    if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
        return value[1:-1]
    return re.sub(r"(^|\s+)#.*$", "", value)


def _is_local_address(value: str) -> bool:
    if "://" not in value:
        return True
    try:
        return urlsplit(value).hostname in _LOOPBACK_HOSTS
    except ValueError:
        return False


def _is_machine_setting(name: str, value: str) -> bool:
    if name in _NETWORK_SETTINGS or name.startswith("ALLOW_") or name.startswith(("OUTPUT_", "MODELS_")):
        return True
    if name in {"DB_PATH", "LORA_ROOT"} or name.endswith(("_PATH", "_DIR", "_ROOT")):
        return True
    return bool(re.match(r"\.{0,2}/|[A-Za-z]:[\\/]", value))


def _read_settings(path: Path) -> dict[str, str]:
    return {name: _unquoted(value) for name, value in read_env(path).items()}


def _plan_settings(source: StudioLayout, target: StudioLayout) -> SettingsPlan:
    """Choose what to carry. The source may come from someone else, so only names this
    Studio knows are taken, and only with values that cannot run anything."""

    defaults = _read_settings(target.root / ".env.example")
    source_defaults = {**defaults, **_read_settings(source.root / ".env.example")}
    current = _read_settings(target.settings_file)
    known = defaults.keys() | _UNLISTED_SETTINGS
    carried: dict[str, str] = {}
    kept: list[str] = []
    skipped: list[str] = []
    for name, value in _read_settings(source.settings_file).items():
        if value == source_defaults.get(name, "") or value == current.get(name):
            continue
        if (
            name not in known
            or not _LITERAL_VALUE.fullmatch(value)
            or not _is_local_address(value)
            or _is_machine_setting(name, value)
        ):
            skipped.append(name)
        elif name in current and current[name] != defaults.get(name, ""):
            kept.append(name)
        else:
            carried[name] = value
    return SettingsPlan(carried, tuple(sorted(kept)), tuple(sorted(skipped)))


def _movable_models(
    source: StudioLayout, target: StudioLayout, manifests: list[ModelManifest]
) -> tuple[ModelMove, ...]:
    before_1_1 = source.version is None or version_key(source.version) < version_key("1.1.0-rc.1")
    moves: list[ModelMove] = []
    seen: set[Path] = set()
    for manifest in manifests:
        destination = local_install_destination(
            manifest.runtime, manifest.local_path, manifest.default_params, repo_root=target.root
        )
        if destination is None or destination in seen:
            continue
        try:
            folder = source.root / destination.relative_to(target.root)
        except ValueError:
            continue
        if before_1_1 and folder.name in _WRONG_MODEL_BEFORE_1_1:
            continue
        if not folder.is_dir() or occupied_entries(destination):
            continue
        try:
            locate_model_root(
                folder,
                runtime=manifest.runtime,
                local_path=manifest.local_path,
                remote_ref=manifest.remote_ref,
                default_params=manifest.default_params,
                manifest_id=manifest.id,
                repo_root=target.root,
            )
        except ModelInstallError:
            continue
        seen.add(destination)
        size = sum((folder / item).stat().st_size for item in _files(folder))
        moves.append(ModelMove(manifest, folder, size))
    return tuple(moves)


def _check_source(source: StudioLayout, target: StudioLayout) -> None:
    if source.data_dir.resolve() == target.data_dir.resolve():
        raise StudioManageError("same_studio", "This is the Studio that is running now.")
    if source.image_folder != target.image_folder:
        raise StudioManageError(
            "unsupported_layout",
            f"The image folders have different names ({source.image_folder} and "
            f"{target.image_folder}). Give OUTPUT_IMAGE_DIR the same last name in both.",
        )
    if source.version and target.version:
        try:
            newer = version_key(source.version) > version_key(target.version)
        except ValueError:
            newer = False
        if newer:
            raise StudioManageError(
                "newer_version",
                f"The works were made by Studio {source.version}, newer than this one "
                f"({target.version}).",
            )


def _in_use(exc: DataDirectoryInUseError) -> StudioManageError:
    return StudioManageError(
        "source_running",
        f"The other Studio is still running. Stop it first ({exc}).",
        status_code=409,
    )


def _new_output_files(source: StudioLayout, target: StudioLayout) -> list[tuple[Path, int]]:
    if source.outputs_dir.resolve() == target.outputs_dir.resolve():
        return []
    return [
        (relative, (source.outputs_dir / relative).stat().st_size)
        for relative in _output_files(source)
        if not (target.outputs_dir / relative).exists()
    ]


def _new_loras(source: StudioLayout, target: StudioLayout) -> list[tuple[Path, int]]:
    folder = source.root / "models" / "loras"
    return [
        (relative, (folder / relative).stat().st_size)
        for relative in _files(folder)
        if not (target.root / "models" / "loras" / relative).exists()
    ]


def _count_json(folder: Path) -> int:
    return sum(1 for _ in folder.glob("[!.]*.json")) if folder.is_dir() else 0


def plan_import(
    source_path: str | Path, target: StudioLayout, manifests: list[ModelManifest]
) -> ImportPlan:
    """What an import would do. Nothing is written."""

    source = source_layout(source_path)
    _check_source(source, target)
    try:
        with hold_if_present(source.data_dir):
            rows, _repository, temporary = _read_job_rows(source)
            temporary.cleanup()
            rewriter = _Rewriter(source, target)
            for row in rows:
                rewriter.learn_ids(row["id"], _job_outputs(row))
            assets = source.data_dir / "assets"
            works = new_works = missing = 0
            for path in assets.glob("[!.]*.json") if assets.is_dir() else ():
                works += 1
                if not (target.data_dir / "assets" / rewriter.text(path.name)).exists():
                    new_works += 1
                try:
                    recorded = json.loads(path.read_text(encoding="utf-8"))["path"]
                    parts = split_recorded_path(recorded, source.recorded_prefixes)
                except (OSError, ValueError, KeyError, TypeError):
                    parts = None
                if parts is None or not source.outputs_dir.joinpath(*parts).is_file():
                    missing += 1
            outputs = _new_output_files(source, target)
            loras = _new_loras(source, target)
            return ImportPlan(
                source=source,
                works=works,
                new_works=new_works,
                projects=_count_json(source.data_dir / "projects"),
                stories=_count_json(source.data_dir / "stories"),
                unfinished_jobs=sum(row["status"] not in TERMINAL_JOB_STATUSES for row in rows),
                missing_files=missing,
                copy_bytes=sum(size for _, size in outputs + loras),
                loras=len(loras),
                models=_movable_models(source, target, manifests),
                settings=_plan_settings(source, target),
                free_bytes=shutil.disk_usage(_existing_parent(target.outputs_dir)).free,
            )
    except DataDirectoryInUseError as exc:
        raise _in_use(exc) from exc


def _existing_parent(path: Path) -> Path:
    while not path.exists():
        path = path.parent
    return path


class _Created:
    """Files and folders an import made, so a failure can take them back."""

    def __init__(self) -> None:
        self._paths: list[Path] = []

    def folder(self, path: Path) -> None:
        missing = []
        while not path.exists():
            missing.append(path)
            path = path.parent
        for item in reversed(missing):
            item.mkdir()
            self._paths.append(item)

    def file(self, path: Path) -> None:
        self._paths.append(path)

    def undo(self) -> None:
        for path in reversed(self._paths):
            try:
                if path.is_dir():
                    path.rmdir()  # stays when something else has been put there
                else:
                    path.unlink(missing_ok=True)
            except OSError:
                continue


def _require_space(folder: Path, needed: int) -> None:
    free = shutil.disk_usage(_existing_parent(folder)).free
    if free < needed + _SPACE_MARGIN_BYTES:
        raise StudioManageError(
            "insufficient_space",
            f"Not enough free disk space: about {needed / 2**30:.1f} GiB is needed and "
            f"{free / 2**30:.1f} GiB is free.",
            status_code=507,
        )


def _apply_settings(target: StudioLayout, carried: dict[str, str]) -> Path | None:
    """Write ``carried`` into the ``.env``; returns where the previous one was kept."""

    path = target.settings_file
    backup: Path | None = None
    lines: list[str] = []
    if path.is_file():
        backup = path.with_name(f".env.before-import-{time.strftime('%Y%m%d-%H%M%S')}")
        shutil.copy2(path, backup)
        lines = path.read_text(encoding="utf-8").splitlines()
    remaining = dict(carried)
    for index, line in enumerate(lines):
        name = line.strip().removeprefix("export ").partition("=")[0].strip()
        if name in carried and not line.lstrip().startswith("#"):
            lines[index] = f"{name}={carried[name]}"
            remaining.pop(name, None)
    lines += [f"{name}={value}" for name, value in remaining.items()]
    temporary = path.with_name(".env.import-tmp")
    temporary.touch(mode=0o600)
    temporary.write_text("\n".join(lines) + "\n", encoding="utf-8")
    if backup is not None:
        shutil.copymode(backup, temporary)
    os.replace(temporary, path)
    return backup


def import_studio(
    source_path: str | Path,
    target: StudioLayout,
    manifests: list[ModelManifest],
    *,
    include_settings: bool = True,
    include_models: bool = False,
    progress: Progress = _no_progress,
    cancelled: Callable[[], bool] = _never_cancelled,
) -> ImportResult:
    """Add the works of another Studio to ``target``."""

    source = source_layout(source_path)
    _check_source(source, target)
    try:
        with hold_if_present(source.data_dir):
            result = _import_works(source, target, progress, cancelled)
            if include_settings:
                settings = _plan_settings(source, target)
                if settings.carried:
                    try:
                        result.settings_backup = _apply_settings(target, settings.carried)
                    except OSError as exc:
                        raise StudioManageError(
                            "settings_failed",
                            f"The works were added, but the settings were not: {exc}",
                            status_code=500,
                        ) from exc
                    result.settings_applied = tuple(sorted(settings.carried))
            if include_models:
                _import_models(source, target, manifests, result, progress, cancelled)
            return result
    except DataDirectoryInUseError as exc:
        raise _in_use(exc) from exc


def _import_works(
    source: StudioLayout,
    target: StudioLayout,
    progress: Progress,
    cancelled: Callable[[], bool],
) -> ImportResult:
    result = ImportResult()
    rows, reader, temporary = _read_job_rows(source)
    created = _Created()
    try:
        rewriter = _Rewriter(source, target)
        for row in rows:
            rewriter.learn_ids(row["id"], _job_outputs(row))

        outputs = _new_output_files(source, target)
        loras = _new_loras(source, target)
        records = list(_data_files(source))
        total = sum(size for _, size in outputs + loras)
        _require_space(target.outputs_dir, total)

        copies = [
            (source.outputs_dir / item, target.outputs_dir / item, size) for item, size in outputs
        ]
        lora_root = Path("models") / "loras"
        copies += [
            (source.root / lora_root / item, target.root / lora_root / item, size)
            for item, size in loras
        ]
        done = 0
        for origin, destination, size in copies:
            _stop_if(cancelled)
            created.folder(destination.parent)
            if not destination.exists():
                copy_file_atomic(origin, destination)
                created.file(destination)
                result.files_added += 1
            done += size
            progress("files", done, total)

        for index, relative in enumerate(records, start=1):
            _stop_if(cancelled)
            origin = source.data_dir / relative
            destination = target.data_dir / relative.with_name(rewriter.text(relative.name))
            if not destination.exists():
                created.folder(destination.parent)
                payload = _read_json(origin)
                if payload is None:
                    copy_file_atomic(origin, destination)
                else:
                    write_json_atomic(destination, rewriter.value(payload))
                created.file(destination)
                if relative.parts[0] == "assets":
                    result.works_added += 1
            progress("records", index, len(records))

        finished = []
        for row in rows:
            if row["status"] not in TERMINAL_JOB_STATUSES:
                # Importing a waiting job would start it here at the next launch.
                result.unfinished_jobs += 1
                continue
            for column in ("request_json", "result_json"):
                try:
                    row[column] = json.dumps(
                        rewriter.value(json.loads(row[column])), ensure_ascii=True
                    ) if row[column] else row[column]
                except (TypeError, ValueError, RecursionError):
                    break
            if reader.is_readable_row(row):
                finished.append(row)
            else:
                result.unreadable_jobs += 1
        _stop_if(cancelled)
        created.folder(target.data_dir)
        repository = JobRepository(target.data_dir / target.db_name)
        result.jobs_added = repository.insert_raw_rows(finished)
        return result
    except BaseException:
        created.undo()
        raise
    finally:
        temporary.cleanup()


def _stop_if(cancelled: Callable[[], bool]) -> None:
    if cancelled():
        raise StudioManageError("cancelled", "Stopped before anything was added.")


def _read_json(path: Path) -> Any:
    if path.suffix != ".json":
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (UnicodeDecodeError, ValueError, RecursionError):
        return None


def _import_models(
    source: StudioLayout,
    target: StudioLayout,
    manifests: list[ModelManifest],
    result: ImportResult,
    progress: Progress,
    cancelled: Callable[[], bool],
) -> None:
    """Copy weights one model at a time; one that fails does not undo the works."""

    moves = _movable_models(source, target, manifests)
    for index, move in enumerate(moves):
        if cancelled():
            return
        progress("models", index, len(moves))
        manifest = move.manifest
        try:
            install_from_local_folder(
                source_path=str(move.source),
                runtime=manifest.runtime,
                local_path=manifest.local_path,
                remote_ref=manifest.remote_ref,
                default_params=manifest.default_params,
                manifest_id=manifest.id,
                repo_root=target.root,
            )
        except (ModelInstallError, OSError) as exc:
            result.models_failed[manifest.public_model_id] = str(exc)
        else:
            result.models_added.append(manifest.public_model_id)
    progress("models", len(moves), len(moves))


def _snapshot_database(source: Path, destination: Path) -> None:
    """A consistent copy of a database that may be in use."""

    with closing(sqlite3.connect(source)) as origin, closing(sqlite3.connect(destination)) as copy:
        origin.backup(copy)
        copy.execute("PRAGMA journal_mode=DELETE")


def pack_studio(
    source: StudioLayout,
    destination_parent: str | Path,
    manifests: list[ModelManifest],
    *,
    include_models: bool = False,
    progress: Progress = _no_progress,
    cancelled: Callable[[], bool] = _never_cancelled,
) -> Path:
    """Copy this Studio's works into a new folder under ``destination_parent``.

    It may run while the Studio is in use. Names that look like keys or
    passwords are left out of the settings.
    """

    parent = Path(destination_parent).expanduser()
    if not parent.is_absolute() or not parent.is_dir():
        raise StudioManageError("invalid_destination", f"This folder does not exist: {parent}")
    parent = parent.resolve()
    if any(_is_inside(parent, item) for item in (source.root, source.data_dir)):
        raise StudioManageError(
            "invalid_destination", "Choose a folder outside the Studio folder."
        )

    copies = [(source.outputs_dir / item, Path("outputs") / item) for item in _output_files(source)]
    lora_root = source.root / "models" / "loras"
    copies += [(lora_root / item, Path("models/loras") / item) for item in _files(lora_root)]
    if include_models:
        copies += _model_files(source, manifests)
    copies += [(source.data_dir / item, Path("data") / item) for item in _data_files(source)]
    sizes = {origin: origin.stat().st_size for origin, _ in copies}
    total = sum(sizes.values())
    _require_space(parent, total)

    name = f"creative-ai-studio-move-{time.strftime('%Y%m%d-%H%M%S')}"
    final = parent / name
    working = parent / f"{name}.incomplete"
    if final.exists() or working.exists():
        raise StudioManageError("invalid_destination", f"{final} already exists.", status_code=409)
    working.mkdir()
    try:
        (working / "data").mkdir()
        (working / "outputs").mkdir()
        done = 0
        for origin, relative in copies:
            _stop_if(cancelled)
            target = working / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            try:
                shutil.copy2(origin, target)
            except FileNotFoundError:
                continue  # removed while the Studio kept running
            done += sizes[origin]
            progress("files", done, total)
        database = source.data_dir / source.db_name
        if database.is_file():
            _snapshot_database(database, working / "data" / source.db_name)
        else:
            JobRepository(working / "data" / source.db_name)
        defaults = read_env(source.root / ".env.example")
        settings = {
            key: value
            for key, value in read_env(source.settings_file).items()
            if value != defaults.get(key, "") and not _SECRET_NAME.search(key)
        }
        (working / BUNDLE_SETTINGS).write_text(
            "".join(f"{key}={value}\n" for key, value in settings.items()), encoding="utf-8"
        )
        write_bundle_file(working, source)
        working.rename(final)
    except BaseException:
        shutil.rmtree(working, ignore_errors=True)
        raise
    return final


def _model_files(
    source: StudioLayout, manifests: list[ModelManifest]
) -> list[tuple[Path, Path]]:
    files: dict[Path, Path] = {}
    for manifest in manifests:
        folder = local_install_destination(
            manifest.runtime, manifest.local_path, manifest.default_params, repo_root=source.root
        )
        if folder is None or not _is_inside(folder, source.root) or not occupied_entries(folder):
            continue
        for item in _files(folder):
            files[folder / item] = (folder / item).relative_to(source.root)
    return list(files.items())


__all__ = [
    "ImportPlan",
    "ImportResult",
    "ModelMove",
    "SettingsPlan",
    "import_studio",
    "pack_studio",
    "plan_import",
]
