"""Remove a Studio folder, keeping the works unless told otherwise.

Standard library only: it also has to run when the Studio's own environment is
broken. Only what a release ships or the Studio creates is deleted; anything
else found in the folder stays, and so does the folder.
"""

from __future__ import annotations

import os
import shutil
import sys
import time
from dataclasses import dataclass
from pathlib import Path

from core.storage.ownership import DataDirectoryInUseError, hold_if_present
from core.studio.layout import (
    BUNDLE_SETTINGS,
    StudioLayout,
    StudioManageError,
    is_studio_folder,
    write_bundle_file,
)

#: Top-level names of a release (``tests/test_studio_uninstall.py`` compares them
#: with the repository) and what setup and use add.
RELEASE_ENTRIES = frozenset(
    {
        ".agents", ".claude", ".codex", ".env.example", ".gitattributes", ".github", ".gitignore",
        ".nvmrc", ".python-version", "AGENTS.md", "CHANGELOG.md", "CLAUDE.md", "CONTRIBUTING.md",
        "LICENSE", "Makefile", "README.ja.md", "README.md", "SECURITY.md",
        "THIRD_PARTY_NOTICES.md", "VERSION", "apps", "bootstrap", "constraints.txt", "core",
        "docs", "generators", "models", "pyproject.toml", "requirements.txt", "scripts",
        "setup.sh", "tests",
    }
)
CREATED_ENTRIES = frozenset(
    {
        "venv", "data", "outputs", ".env", "__pycache__", ".pytest_cache", ".ruff_cache",
        ".mypy_cache", ".DS_Store",
    }
)


@dataclass(frozen=True)
class UninstallPlan:
    layout: StudioLayout
    removed: tuple[str, ...]
    #: Entries the Studio did not make; they and the folder stay.
    left: tuple[str, ...]
    #: Works kept outside the Studio folder by ``.env``; never touched.
    outside: tuple[Path, ...]
    works_bytes: int
    models_bytes: int


@dataclass(frozen=True)
class UninstallResult:
    kept_in: Path | None
    folder_removed: bool
    failed: tuple[str, ...]


def folder_bytes(path: Path) -> int:
    total = 0
    for folder, _, names in os.walk(path, followlinks=False):
        for name in names:
            try:
                total += os.lstat(os.path.join(folder, name)).st_size
            except OSError:
                continue
    return total


def _inside(path: Path, root: Path) -> bool:
    return root in path.resolve().parents


def _is_created(name: str) -> bool:
    return name in CREATED_ENTRIES or name.startswith((".env.before-import-", "._"))


def plan_uninstall(layout: StudioLayout) -> UninstallPlan:
    root = layout.root
    if not is_studio_folder(root) or root.parent == root or root == Path.home().resolve():
        raise StudioManageError("not_a_studio", f"This is not a Studio folder: {root}")
    if (root / ".git").exists():
        raise StudioManageError(
            "git_checkout", "This folder is a git checkout with its own history."
        )
    if os.name == "nt" and _inside(Path(sys.executable), root):
        raise StudioManageError(
            "python_inside", "Windows cannot delete the Python that is running this."
        )
    names = sorted(item.name for item in root.iterdir())
    works = (layout.data_dir, layout.outputs_dir)
    removed = tuple(name for name in names if name in RELEASE_ENTRIES or _is_created(name))
    return UninstallPlan(
        layout=layout,
        removed=removed,
        left=tuple(name for name in names if name not in removed),
        outside=tuple(item for item in works if item.exists() and not _inside(item, root)),
        works_bytes=sum(folder_bytes(item) for item in works if _inside(item, root)),
        models_bytes=folder_bytes(root / "models"),
    )


def _keep(plan: UninstallPlan, *, models: bool) -> Path:
    """Move the works into a folder next to the Studio that can be imported again."""

    layout = plan.layout
    root = layout.root
    kept = root.parent / f"creative-ai-studio-works-{time.strftime('%Y%m%d-%H%M%S')}"
    moves: list[tuple[Path, Path]] = []
    # Outputs first: a layout may keep them inside the data folder.
    for item, name in ((layout.outputs_dir, "outputs"), (layout.data_dir, "data")):
        if not item.is_dir() or not _inside(item, root):
            continue
        if item.is_symlink():
            raise StudioManageError("unsupported_layout", f"{item} is a link.")
        moves.append((item, kept / name))
    if models:
        moves.append((root / "models", kept / "models"))
    elif (root / "models" / "loras").is_dir():
        moves.append((root / "models" / "loras", kept / "models" / "loras"))
    if layout.settings_file.is_file():
        moves.append((layout.settings_file, kept / BUNDLE_SETTINGS))

    kept.mkdir()
    moved: list[tuple[Path, Path]] = []
    try:
        write_bundle_file(kept, layout)
        for origin, target in moves:
            target.parent.mkdir(parents=True, exist_ok=True)
            origin.rename(target)
            moved.append((origin, target))
    except BaseException:
        for origin, target in reversed(moved):
            target.rename(origin)
        shutil.rmtree(kept, ignore_errors=True)
        raise
    return kept


def uninstall_studio(
    plan: UninstallPlan, *, keep_works: bool = True, keep_models: bool = False
) -> UninstallResult:
    root = plan.layout.root
    try:
        with hold_if_present(plan.layout.data_dir):
            pass
    except DataDirectoryInUseError as exc:
        raise StudioManageError(
            "studio_running", "The Studio is running. Stop it first.", status_code=409
        ) from exc

    os.chdir(root.parent)  # a folder that is the current one cannot be removed everywhere
    kept: Path | None = None
    if keep_works:
        try:
            kept = _keep(plan, models=keep_models)
        except OSError as exc:
            raise StudioManageError(
                "keep_failed", f"The works could not be set aside, so nothing was removed: {exc}"
            ) from exc

    failed: list[str] = []
    for name in plan.removed:
        path = root / name
        try:
            if path.is_symlink() or path.is_file():
                path.unlink()
            elif path.is_dir():
                shutil.rmtree(path)
        except OSError:
            failed.append(name)
    try:
        root.rmdir()
    except OSError:
        pass
    return UninstallResult(kept_in=kept, folder_removed=not root.exists(), failed=tuple(failed))


__all__ = ["UninstallPlan", "UninstallResult", "folder_bytes", "plan_uninstall", "uninstall_studio"]
