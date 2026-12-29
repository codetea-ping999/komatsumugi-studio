"""Where one Studio folder keeps its works and settings. Standard library only."""

from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass
from pathlib import Path, PurePosixPath, PureWindowsPath

from core.storage.json_files import write_json_atomic

#: Marks a folder made by :func:`core.studio.transfer.pack_studio`.
BUNDLE_FILE = "studio-move.json"
BUNDLE_FORMAT = 1
BUNDLE_SETTINGS = "settings.env"


class StudioManageError(Exception):
    """A refusal or failure with a ``code`` that the CLI and the UI translate."""

    def __init__(self, code: str, message: str, *, status_code: int = 422) -> None:
        super().__init__(message)
        self.code = code
        self.status_code = status_code


@dataclass(frozen=True)
class StudioLayout:
    root: Path
    version: str | None
    data_dir: Path
    db_name: str
    outputs_dir: Path
    #: How output paths start inside the saved records, e.g. ``outputs``.
    recorded_prefixes: tuple[str, ...]
    settings_file: Path
    #: Name of the image folder below ``outputs_dir``.
    image_folder: str = "images"
    is_bundle: bool = False


def read_env(path: Path) -> dict[str, str]:
    """``KEY=value`` lines with the value exactly as written (quotes included)."""

    values: dict[str, str] = {}
    if not path.is_file():
        return values
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if line.startswith("export "):
            line = line[len("export ") :].lstrip()
        key, separator, value = line.partition("=")
        if separator and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", key):
            values[key] = value.strip()
    return values


def _plain(name: str, value: str) -> str:
    """The value of a path setting; anything only a shell could expand is refused."""

    if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
        value = value[1:-1]
    else:
        value = re.sub(r"\s+#.*$", "", value)
    if "$" in value or "`" in value or value.startswith("~"):
        raise StudioManageError(
            "unsupported_layout", f"{name} in .env uses a shell expression: {value}"
        )
    return value


def is_studio_folder(root: Path) -> bool:
    return (root / "scripts" / "run_studio.sh").is_file() and (root / "core").is_dir()


def read_version(root: Path) -> str | None:
    try:
        return (root / "VERSION").read_text(encoding="utf-8").strip() or None
    except OSError:
        return None


def version_key(version: str) -> tuple[int, int, int, int, tuple[tuple[int, int | str], ...]]:
    """Sort key where ``1.2.0-rc.2`` < ``1.2.0-rc.10`` < ``1.2.0``."""

    match = re.fullmatch(r"v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?", version.strip())
    if match is None:
        raise ValueError(f"not a release version: {version!r}")
    pre = match.group(4)
    parts: tuple[tuple[int, int | str], ...] = tuple(
        (0, int(part)) if part.isdigit() else (1, part) for part in (pre or "").split(".") if part
    )
    return (int(match[1]), int(match[2]), int(match[3]), 0 if pre else 1, parts)


def studio_layout(root: Path, *, environ: dict[str, str] | None = None) -> StudioLayout:
    """Read the layout of a Studio folder from its ``.env`` (and ``environ``, if given)."""

    env = {**read_env(root / ".env"), **(environ or {})}

    def setting(name: str) -> str:
        return _plain(name, env.get(name, ""))

    image_dir = setting("OUTPUT_IMAGE_DIR")
    if not image_dir:
        image_dir = str(Path(setting("OUTPUT_DIR") or "outputs") / "images")
    prefix = str(Path(image_dir).parent)
    outputs_dir = Path(os.path.abspath(root / prefix))
    for name in ("OUTPUT_AUDIO_DIR", "OUTPUT_TEXT_DIR"):
        value = setting(name)
        if value and Path(os.path.abspath(root / value)).parent != outputs_dir:
            raise StudioManageError(
                "unsupported_layout",
                f"{name} is outside the folder that holds the images: {value}",
            )
    db_path = Path(os.path.abspath(root / (setting("DB_PATH") or "data/jobs.db")))
    return StudioLayout(
        root=root,
        version=read_version(root),
        data_dir=db_path.parent,
        db_name=db_path.name,
        outputs_dir=outputs_dir,
        recorded_prefixes=tuple(dict.fromkeys((prefix, str(outputs_dir)))),
        settings_file=root / ".env",
        image_folder=Path(image_dir).name,
    )


def _bundle_layout(root: Path) -> StudioLayout:
    try:
        payload = json.loads((root / BUNDLE_FILE).read_text(encoding="utf-8"))
        supported = payload["format"] == BUNDLE_FORMAT
        prefixes = tuple(str(item) for item in payload["recorded_prefixes"])
        db_name = str(payload["db_name"])
        image_folder = str(payload["image_folder"])
        version = payload.get("version")
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
        raise StudioManageError("not_a_studio", f"{root / BUNDLE_FILE} cannot be read") from exc
    if any(name in ("", "..") or Path(name).name != name for name in (db_name, image_folder)):
        raise StudioManageError("not_a_studio", f"{root / BUNDLE_FILE} cannot be read")
    if not supported:
        raise StudioManageError("newer_version", "This folder was made by a newer Studio.")
    return StudioLayout(
        root=root,
        version=version if isinstance(version, str) else None,
        data_dir=root / "data",
        db_name=db_name,
        outputs_dir=root / "outputs",
        recorded_prefixes=prefixes,
        settings_file=root / BUNDLE_SETTINGS,
        image_folder=image_folder,
        is_bundle=True,
    )


def source_layout(path: str | Path) -> StudioLayout:
    """The layout of a folder the user chose: another Studio, or a packed one."""

    raw = Path(path).expanduser()
    if not raw.is_absolute():
        raise StudioManageError("invalid_source", "The source folder must be an absolute path.")
    try:
        root = raw.resolve(strict=True)
    except (OSError, RuntimeError) as exc:
        raise StudioManageError(
            "invalid_source", f"The source folder does not exist: {path}"
        ) from exc
    if (root / BUNDLE_FILE).is_file():
        layout = _bundle_layout(root)
    elif is_studio_folder(root):
        layout = studio_layout(root)
    else:
        raise StudioManageError("not_a_studio", f"This is not a Studio folder: {root}")
    if not (layout.data_dir / layout.db_name).is_file():
        raise StudioManageError("no_works", f"No works were found in {layout.data_dir}.")
    return layout


def write_bundle_file(folder: Path, layout: StudioLayout) -> None:
    write_json_atomic(
        folder / BUNDLE_FILE,
        {
            "format": BUNDLE_FORMAT,
            "version": layout.version,
            "db_name": layout.db_name,
            "image_folder": layout.image_folder,
            "recorded_prefixes": list(layout.recorded_prefixes),
        },
    )


def split_recorded_path(value: str, prefixes: tuple[str, ...]) -> tuple[str, ...] | None:
    """Parts below the outputs folder of a recorded path, or ``None`` for other text.

    Records written on Windows use backslashes, so both separators are accepted
    whatever machine reads them.
    """

    if len(value) > 4096 or "\n" in value:
        return None
    for prefix in prefixes:
        windows = bool(PureWindowsPath(prefix).drive) or value.startswith(prefix + "\\")
        flavour = PureWindowsPath if windows else PurePosixPath
        try:
            parts = flavour(value).relative_to(flavour(prefix)).parts
        except ValueError:
            continue
        # A backslash or colon left in a part would be a separator or drive on Windows.
        if parts and not any(part == ".." or "\\" in part or ":" in part for part in parts):
            return parts
    return None
