"""Standalone CPU worker, intentionally run by the operator's GNM Python venv.

No Studio packages required here. The parent validates the fixed-size geometry
before using it in Studio's existing GLB writer. Never load network weights.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import sys


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--weight", type=Path, required=True)
    parser.add_argument("--sha256", required=True)
    parser.add_argument("--pose", choices=("neutral", "wave"), required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    # Copy to the private worker directory while hashing, so the loader sees
    # precisely the verified bytes even if the source path changes afterward.
    verified_weight = args.output.with_name("verified-gnm-body.npz")
    digest = hashlib.sha256()
    total = 0
    with args.weight.open("rb") as stream, verified_weight.open("xb") as copy:
        while chunk := stream.read(1024 * 1024):
            total += len(chunk)
            if total > 100 * 1024 * 1024:
                return 3
            digest.update(chunk)
            copy.write(chunk)
    if digest.hexdigest() != args.sha256:
        return 3
    # Source is a trusted operator-local directory, not a request-controlled
    # module path. Isolated Python startup (-I -B) precedes this explicit import.
    sys.path.insert(0, str(args.source))
    try:
        import numpy as np
        from gnm.shape import gnm_numpy
    except ImportError:
        return 4

    gnm = gnm_numpy.GNM.from_custom_file(str(verified_weight))
    identity = np.zeros(gnm.identity_dim, np.float32)
    identity[gnm.identity_names.index("body_000")] = 0.35
    expression = np.zeros(gnm.expression_dim, np.float32)
    rotations = np.zeros((gnm.num_joints, 3), np.float32)
    if args.pose == "wave":
        rotations[gnm.joint_names.index("left_arm"), 2] = np.deg2rad(55)
        rotations[gnm.joint_names.index("left_elbow"), 2] = np.deg2rad(55)
        rotations[gnm.joint_names.index("head"), 1] = np.deg2rad(10)
        rotations = gnm.world_aligned_to_bone_aligned_rotations(rotations)
        expression[gnm.expression_names.index("lower_face_region_000")] = 0.5

    vertices = gnm(identity=identity, expression=expression, rotations=rotations)
    faces = np.asarray(gnm.triangles, dtype=np.int64)
    if vertices.shape != (37105, 3) or faces.shape != (74000, 3):
        raise ValueError("Unexpected GNM topology")
    if not np.isfinite(vertices).all() or faces.min() != 0 or faces.max() >= len(vertices):
        raise ValueError("Invalid GNM geometry")
    normals = gnm_numpy.compute_vertex_normals(vertices, faces)
    if normals.shape != vertices.shape or not np.isfinite(normals).all():
        raise ValueError("Invalid GNM normals")
    result = {
        "identity_sha256": hashlib.sha256(identity.tobytes()).hexdigest(),
        "pose": args.pose,
        "positions": vertices.tolist(),
        "normals": normals.tolist(),
        "indices": faces.reshape(-1).tolist(),
    }
    args.output.write_text(
        json.dumps(result, allow_nan=False, separators=(",", ":")),
        encoding="utf-8",
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
