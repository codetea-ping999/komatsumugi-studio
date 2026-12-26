"""Operator-configured local GNM Body preview. No inference or imports at discovery."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
import sys

ENV_ROOT = "STUDIO_GNM_BODY_ROOT"
GNM_MODEL_IDS = frozenset({"gnm-body-preview", "gnm-body-preview-local"})
# One known local preview checkpoint, verified again before every inference.
WEIGHT_SHA256 = "262c7a3ff1a3b28926b3b251324a58c465eace7a8d1950c9da28f41db3556353"
SOURCE_REVISION = "69a73d4e70c0daacdb2af9e71cc8e52260868781"
IDENTITY_SHA256 = "2f9546934c0f43dc7c94fd11f73d58faf4aab170ab71b65413103b1b3f54e7a1"
VERTICES = 37105
TRIANGLES = 74000
POSES = frozenset({"neutral", "wave"})


@dataclass(frozen=True)
class GnmBodyConfig:
    root: Path
    python: Path
    source: Path
    weight: Path


def configured_gnm_body() -> GnmBodyConfig:
    """Resolve only operator-trusted, explicit local files. Never search or install."""
    if sys.platform != "darwin":
        raise ValueError(
            "GNM Body preview has only been verified on macOS; it is unavailable on this platform."
        )
    raw = os.getenv(ENV_ROOT, "").strip()
    if not raw:
        raise ValueError(
            f"GNM Body preview is opt-in. Set {ENV_ROOT} to a verified local GNM bundle."
        )
    try:
        root = Path(raw).expanduser()
        if not root.is_absolute() or not root.is_dir():
            raise ValueError
        root = root.resolve()
        # Keep the venv's lexical python path (it may symlink to the system
        # python). Resolving that symlink would bypass the venv's interpreter.
        python = root / "venv" / "bin" / "python"
        source = root / "gnm-src"
        weight = root / "gnm_body.npz"
        if not (python.is_file() and os.access(python, os.X_OK)):
            raise ValueError
        if not (source / "gnm" / "shape" / "gnm_numpy.py").is_file():
            raise ValueError
        if not weight.is_file() or weight.stat().st_size > 100 * 1024 * 1024:
            raise ValueError
    except (OSError, RuntimeError, ValueError) as exc:
        raise ValueError(
            "GNM Body local bundle is incomplete. Expected venv/bin/python, "
            "gnm-src and the verified gnm_body.npz."
        ) from exc
    return GnmBodyConfig(root, python, source, weight)
