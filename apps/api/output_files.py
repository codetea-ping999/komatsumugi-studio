"""Which files under the output root the ``/outputs`` mount may serve."""

from __future__ import annotations

import os
from pathlib import Path, PurePath

from starlette.staticfiles import StaticFiles

# Folders the studio itself writes beside the image output folder.
_GENERATED_FOLDERS = frozenset(
    {"images", "audio", "videos", "models3d", "text", "exports"}
)


def served_output_folders(output_dir: Path) -> frozenset[str]:
    """Return the top-level folders of ``output_dir.parent`` that are served."""

    return _GENERATED_FOLDERS | {Path(os.path.abspath(output_dir)).name}


def is_served_output(relative_path: PurePath, output_dir: Path) -> bool:
    """Say whether a path relative to the output root is served."""

    parts = relative_path.parts
    return bool(parts) and parts[0] in served_output_folders(output_dir)


class OutputFiles(StaticFiles):
    """Serve generated files only, not everything beside the output folder.

    The output root is the parent of ``OUTPUT_IMAGE_DIR``. With a value such as
    ``~/Pictures`` that parent is the user's home folder, so serving the whole
    root would expose files the studio never wrote.
    """

    def __init__(self, output_dir: Path) -> None:
        super().__init__(directory=output_dir.parent)
        self._output_dir = output_dir

    def lookup_path(self, path: str) -> tuple[str, os.stat_result | None]:
        # Starlette has already normalised ``path``, so ".." cannot hide here.
        if not is_served_output(PurePath(path), self._output_dir):
            return "", None
        return super().lookup_path(path)
