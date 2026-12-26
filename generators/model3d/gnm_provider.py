"""Bounded subprocess adapter for a trusted local GNM Body NumPy preview."""

from __future__ import annotations

import json
import math
from pathlib import Path
import subprocess
import tempfile
import time
from typing import TYPE_CHECKING, Any

from core.model3d import TriangleMesh
from core.models.gnm_body import (
    IDENTITY_SHA256,
    POSES,
    TRIANGLES,
    VERTICES,
    WEIGHT_SHA256,
    GnmBodyConfig,
    configured_gnm_body,
)

if TYPE_CHECKING:
    from core.jobs.context import GenerationContext

_TIMEOUT_SECONDS = 45
_MAX_GEOMETRY_BYTES = 16 * 1024 * 1024


def validate_pose(params: dict[str, Any]) -> str:
    # Gallery stamps these bookkeeping fields on reuse jobs; the worker must
    # never read the source asset path (this is a synthetic fixed identity).
    unsupported = set(params) - {
        "pose", "preview_size", "output_format", "source_asset_id",
        "source_job_id", "reference_asset_path", "reuse_action",
    }
    if unsupported:
        raise ValueError("GNM Body preview accepts pose, preview_size and glb output only.")
    pose = params.get("pose", "neutral")
    if not isinstance(pose, str) or pose not in POSES:
        raise ValueError("GNM Body pose must be neutral or wave.")
    if params.get("output_format", "glb") != "glb":
        raise ValueError("GNM Body output format must be glb.")
    return pose


def _read_mesh(path: Path, pose: str) -> TriangleMesh:
    # Worker output is not a generic model input: it has one pinned topology
    # and bounded dimensions. Do not accept arbitrary geometry/paths/metadata.
    if not path.is_file() or path.stat().st_size > _MAX_GEOMETRY_BYTES:
        raise ValueError("GNM worker geometry is missing or exceeds its size limit.")
    data = json.loads(path.read_text(encoding="utf-8"))
    if (
        not isinstance(data, dict)
        or data.get("identity_sha256") != IDENTITY_SHA256
        or data.get("pose") != pose
    ):
        raise ValueError("GNM worker identity or pose did not match its request.")
    positions, normals, indices = (data.get(k) for k in ("positions", "normals", "indices"))

    def vectors(value: object, max_abs: float) -> list[tuple[float, float, float]]:
        if not isinstance(value, list) or len(value) != VERTICES:
            raise ValueError("GNM worker vertex geometry or normals are invalid.")
        parsed: list[tuple[float, float, float]] = []
        for vertex in value:
            if (
                not isinstance(vertex, list)
                or len(vertex) != 3
                or not all(
                    type(x) in (int, float) and abs(x) <= max_abs and math.isfinite(x)
                    for x in vertex
                )
            ):
                raise ValueError("GNM worker vertex geometry or normals are invalid.")
            x, y, z = vertex
            parsed.append((float(x), float(y), float(z)))
        return parsed

    checked_positions = vectors(positions, 5.0)
    checked_normals = vectors(normals, 1.01)
    if (
        not isinstance(indices, list)
        or len(indices) != TRIANGLES * 3
        or not all(type(x) is int and 0 <= x < VERTICES for x in indices)
    ):
        raise ValueError("GNM worker triangle indices are invalid.")
    return TriangleMesh(
        positions=checked_positions,
        normals=checked_normals,
        indices=indices,
        base_color=(0.37, 0.56, 0.68, 1.0),
        roughness=0.8,
        name=f"gnm-body-{pose}",
    )


def build_gnm_mesh(pose: str, context: GenerationContext | None) -> TriangleMesh:
    if pose not in POSES:
        raise ValueError("GNM Body pose must be neutral or wave.")
    config: GnmBodyConfig = configured_gnm_body()
    worker = Path(__file__).with_name("gnm_worker.py")
    with tempfile.TemporaryDirectory(prefix="studio-gnm-") as temporary:
        work = Path(temporary)
        result = work / "geometry.json"
        if context is not None:
            context.raise_if_cancelled()
        # No secrets, network settings, PYTHONPATH or GPU settings forwarded.
        # No shell; source/weight are operator-owned local paths, not job params.
        env = {
            "PATH": "/usr/bin:/bin",
            "HOME": temporary,
            "TMPDIR": temporary,
            "OMP_NUM_THREADS": "1",
            "OPENBLAS_NUM_THREADS": "1",
            "VECLIB_MAXIMUM_THREADS": "1",
        }
        argv = [
            str(config.python), "-I", "-B", str(worker),
            "--source", str(config.source), "--weight", str(config.weight),
            "--sha256", WEIGHT_SHA256, "--pose", pose, "--output", str(result),
        ]
        with subprocess.Popen(  # noqa: S603 - no shell, operator-owned interpreter
            argv, cwd=work, env=env, stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        ) as process:
            deadline = time.monotonic() + _TIMEOUT_SECONDS
            try:
                while process.poll() is None:
                    if context is not None:
                        context.raise_if_cancelled()
                    if time.monotonic() >= deadline:
                        raise RuntimeError("GNM Body CPU worker timed out.")
                    try:
                        process.wait(timeout=0.1)
                    except subprocess.TimeoutExpired:
                        pass
            finally:
                if process.poll() is None:
                    process.kill()
                    process.wait(timeout=5)
            if process.returncode == 3:
                raise ValueError(
                    "GNM Body checkpoint SHA-256 mismatch; use the verified preview weight."
                )
            if process.returncode == 4:
                raise ValueError("GNM Body isolated Python dependencies are unavailable.")
            if process.returncode != 0:
                raise RuntimeError(
                    "GNM Body CPU worker failed; verify the trusted local GNM bundle."
                )
        if context is not None:
            context.raise_if_cancelled()
        return _read_mesh(result, pose)
