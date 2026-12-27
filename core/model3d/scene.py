"""Read a GLB as a placed scene: world bounds, resize/turn, and texture extraction.

Everything here edits the glTF *document* and leaves the geometry, materials,
skins and animations in the binary chunk untouched, so a file made by another
tool keeps whatever this module does not understand.
"""

from __future__ import annotations

import copy
from dataclasses import dataclass
import math
from pathlib import Path
from typing import Any, Literal

import numpy as np

from .glb import (
    GlbError,
    SurfaceTextures,
    TriangleMesh,
    _AccessorReader,
    _list,
    read_container,
    write_container,
)

_MODE_TRIANGLES = 4
_NORMALIZED_MAX = {5120: 127.0, 5121: 255.0, 5122: 32767.0, 5123: 65535.0}
_ROOT_NAME = "fitted-root"
#: Which source axis points up. glTF itself is always Y-up; files converted by
#: hand from Blender or CAD often arrive lying down.
UpAxis = Literal["y", "z", "-z"]
UP_AXES: tuple[str, ...] = ("y", "z", "-z")
TextureSlot = Literal["BaseColor", "Normal", "MetallicRoughness", "Occlusion", "Emissive"]
_IMAGE_SUFFIXES = {"image/png": ".png", "image/jpeg": ".jpg"}


class UnsupportedModelError(GlbError):
    """The file is a readable GLB, but this edit would break it."""


@dataclass(frozen=True, slots=True)
class EmbeddedTexture:
    material: str
    slot: TextureSlot
    suffix: str
    data: bytes


def _node_matrix(node: dict[str, Any]) -> np.ndarray:
    matrix = node.get("matrix")
    if isinstance(matrix, list) and len(matrix) == 16:
        return np.asarray(matrix, dtype=float).reshape(4, 4).T  # glTF is column-major
    result = np.eye(4)
    x, y, z, w = (float(value) for value in node.get("rotation", (0.0, 0.0, 0.0, 1.0)))
    result[:3, :3] = np.array(
        [
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ]
    ) * np.asarray(node.get("scale", (1.0, 1.0, 1.0)), dtype=float)
    result[:3, 3] = node.get("translation", (0.0, 0.0, 0.0))
    return result


def _root_nodes(document: dict[str, Any]) -> list[int]:
    scenes = _list(document, "scenes")
    index = document.get("scene", 0)
    if isinstance(index, int) and 0 <= index < len(scenes) and isinstance(scenes[index], dict):
        return [node for node in _list(scenes[index], "nodes") if isinstance(node, int)]
    return []


def _placed_meshes(document: dict[str, Any]) -> list[tuple[dict[str, Any], np.ndarray]]:
    """Every (mesh, world matrix) the default scene shows."""

    nodes = _list(document, "nodes")
    meshes = _list(document, "meshes")
    placed: list[tuple[dict[str, Any], np.ndarray]] = []
    seen: set[int] = set()
    stack = [(index, np.eye(4)) for index in _root_nodes(document)]
    while stack:
        index, parent = stack.pop()
        if not 0 <= index < len(nodes) or not isinstance(nodes[index], dict):
            continue
        if index in seen:  # glTF nodes form a strict tree
            raise GlbError("GLB node hierarchy loops back on itself.")
        seen.add(index)
        node = nodes[index]
        try:
            world = parent @ _node_matrix(node)
        except (TypeError, ValueError) as exc:
            raise GlbError("A GLB node has a malformed transform.") from exc
        mesh = node.get("mesh")
        if isinstance(mesh, int) and 0 <= mesh < len(meshes) and isinstance(meshes[mesh], dict):
            placed.append((meshes[mesh], world))
        stack.extend(
            (child, world)
            for child in _list(node, "children")
            if isinstance(child, int)
        )
    return placed


def _transform(matrix: np.ndarray, points: np.ndarray) -> np.ndarray:
    return points @ matrix[:3, :3].T + matrix[:3, 3]


def _local_points(reader: _AccessorReader, index: Any) -> np.ndarray:
    try:
        return np.asarray(reader.read_vec3(index), dtype=float).reshape(-1, 3)
    except GlbError:
        # Compressed geometry: the accessor still has to state its box.
        accessor = reader.accessor(index)
        low, high = accessor.get("min"), accessor.get("max")
        if not (isinstance(low, list) and isinstance(high, list) and len(low) == len(high) == 3):
            raise
        corners = np.array(
            [
                [x, y, z]
                for x in (low[0], high[0])
                for y in (low[1], high[1])
                for z in (low[2], high[2])
            ],
            dtype=float,
        )
        if accessor.get("normalized"):  # quantized integers stand for -1..1 or 0..1
            corners = np.maximum(
                corners / _NORMALIZED_MAX.get(accessor.get("componentType", 0), 1.0), -1.0
            )
        return corners


def world_bounds(
    document: dict[str, Any],
    binary: bytes,
    turn: np.ndarray | None = None,
) -> tuple[tuple[float, float, float], tuple[float, float, float]]:
    """Bounding box of the default scene with every node transform applied.

    ``turn`` is an extra rotation applied to the whole scene first.
    """

    reader = _AccessorReader(document, binary or None)
    low = np.full(3, math.inf)
    high = np.full(3, -math.inf)
    for mesh, world in _placed_meshes(document):
        matrix = world if turn is None else turn @ world
        for primitive in _list(mesh, "primitives"):
            attributes = primitive.get("attributes") if isinstance(primitive, dict) else None
            if not isinstance(attributes, dict) or "POSITION" not in attributes:
                continue
            points = _transform(matrix, _local_points(reader, attributes["POSITION"]))
            points = points[np.isfinite(points).all(axis=1)]
            if len(points):
                low = np.minimum(low, points.min(axis=0))
                high = np.maximum(high, points.max(axis=0))
    if not (np.isfinite(low).all() and np.isfinite(high).all()):
        raise GlbError("GLB scene shows no geometry.")
    return (
        (float(low[0]), float(low[1]), float(low[2])),
        (float(high[0]), float(high[1]), float(high[2])),
    )


def _turn_matrix(up_axis: str, yaw_degrees: float) -> np.ndarray:
    upright = np.eye(4)
    if up_axis == "z":
        upright[1:3, 1:3] = [[0.0, 1.0], [-1.0, 0.0]]
    elif up_axis == "-z":
        upright[1:3, 1:3] = [[0.0, -1.0], [1.0, 0.0]]
    elif up_axis != "y":
        raise ValueError(f"up_axis must be one of {', '.join(UP_AXES)}.")
    angle = math.radians(yaw_degrees)
    yaw = np.eye(4)
    yaw[0, 0] = yaw[2, 2] = math.cos(angle)
    yaw[0, 2] = math.sin(angle)
    yaw[2, 0] = -math.sin(angle)
    return yaw @ upright


def fit_glb(
    source: str | Path,
    destination: str | Path,
    *,
    height_m: float,
    up_axis: str = "y",
    yaw_degrees: float = 0.0,
) -> Path:
    """Copy a GLB so it stands upright, ``height_m`` tall, centred on the floor.

    The change is one new root node above the existing scene. Rigged files are
    refused: engines read a skeleton's scale from its joints, so the size has to
    be settled before rigging.
    """

    document, binary = read_container(source)
    if _list(document, "skins"):
        raise UnsupportedModelError(
            "This model already has a skeleton. Set its size before rigging it."
        )
    turn = _turn_matrix(up_axis, yaw_degrees)
    low, high = world_bounds(document, binary, turn)
    height = high[1] - low[1]
    if height <= 1e-9:
        raise UnsupportedModelError("This model is flat from the side, so it has no height to set.")
    scale = height_m / height

    matrix = np.eye(4)
    matrix[:3, :3] = turn[:3, :3] * scale
    matrix[:3, 3] = [
        -scale * (low[0] + high[0]) / 2,
        -scale * low[1],
        -scale * (low[2] + high[2]) / 2,
    ]

    fitted = copy.deepcopy(document)
    roots = _root_nodes(fitted)
    nodes = fitted["nodes"]
    nodes.append(
        {
            "name": _ROOT_NAME,
            "children": roots,
            "matrix": [round(float(value), 9) for value in matrix.T.reshape(-1)],
        }
    )
    fitted["scenes"][fitted.get("scene", 0)]["nodes"] = [len(nodes) - 1]
    return write_container(fitted, binary, destination)


def _image_bytes(
    document: dict[str, Any], reader: _AccessorReader, reference: Any
) -> tuple[str, bytes] | None:
    """The embedded image a material's texture reference points at, if readable."""

    textures, images = _list(document, "textures"), _list(document, "images")
    index = reference.get("index") if isinstance(reference, dict) else None
    if not isinstance(index, int) or not 0 <= index < len(textures):
        return None
    source = textures[index].get("source") if isinstance(textures[index], dict) else None
    if not isinstance(source, int) or not 0 <= source < len(images):
        return None
    image = images[source]
    suffix = _IMAGE_SUFFIXES.get(image.get("mimeType", "")) if isinstance(image, dict) else None
    if suffix is None or "bufferView" not in image:
        return None
    try:
        data, _offset, _stride = reader._view_bytes({"bufferView": image["bufferView"]})
    except GlbError:
        return None
    return suffix, data


def extract_textures(path: str | Path) -> list[EmbeddedTexture]:
    """PNG/JPEG textures embedded in a GLB, by material and purpose."""

    document, binary = read_container(path)
    reader = _AccessorReader(document, binary or None)
    found: list[EmbeddedTexture] = []
    for number, material in enumerate(_list(document, "materials")):
        if not isinstance(material, dict):
            continue
        pbr = material.get("pbrMetallicRoughness")
        pbr = pbr if isinstance(pbr, dict) else {}
        slots: tuple[tuple[TextureSlot, Any], ...] = (
            ("BaseColor", pbr.get("baseColorTexture")),
            ("Normal", material.get("normalTexture")),
            ("MetallicRoughness", pbr.get("metallicRoughnessTexture")),
            ("Occlusion", material.get("occlusionTexture")),
            ("Emissive", material.get("emissiveTexture")),
        )
        for slot, reference in slots:
            image = _image_bytes(document, reader, reference)
            if image is not None:
                found.append(
                    EmbeddedTexture(
                        str(material.get("name") or f"material-{number + 1}"), slot, *image
                    )
                )
    return found


def read_meshes(path: str | Path, *, max_triangles: int) -> list[TriangleMesh]:
    """World-space meshes for drawing a preview.

    Raises :class:`GlbError` for geometry this module cannot read (compressed
    files) and when the scene has more than ``max_triangles``.
    """

    document, binary = read_container(path)
    reader = _AccessorReader(document, binary or None)
    materials = _list(document, "materials")
    meshes: list[TriangleMesh] = []
    total = 0
    for mesh, world in _placed_meshes(document):
        for primitive in _list(mesh, "primitives"):
            attributes = primitive.get("attributes") if isinstance(primitive, dict) else None
            if not isinstance(attributes, dict) or "POSITION" not in attributes:
                continue
            if primitive.get("mode", _MODE_TRIANGLES) != _MODE_TRIANGLES:
                continue
            count = int(
                reader.accessor(primitive.get("indices", attributes["POSITION"])).get("count", 0)
            )
            total += count // 3
            if total > max_triangles:
                raise GlbError(f"Scene has more than {max_triangles} triangles.")
            points = _transform(
                world,
                np.asarray(reader.read_vec3(attributes["POSITION"]), dtype=float).reshape(-1, 3),
            )
            indices = (
                np.asarray(reader.read_indices(primitive["indices"]), dtype=int)
                if "indices" in primitive
                else np.arange(len(points))
            )
            indices = indices[: len(indices) // 3 * 3]
            if len(indices) == 0:
                continue
            if indices.max() >= len(points) or not np.isfinite(points).all():
                raise GlbError("Mesh data is damaged.")
            if np.linalg.det(world[:3, :3]) < 0:
                indices = indices.reshape(-1, 3)[:, ::-1].reshape(-1)
            normals = _vertex_normals(points, indices)
            material_index = primitive.get("material")
            material = (
                materials[material_index]
                if isinstance(material_index, int) and 0 <= material_index < len(materials)
                else {}
            )
            pbr = material.get("pbrMetallicRoughness") or {}
            color = pbr.get("baseColorFactor") or (1.0, 1.0, 1.0, 1.0)
            uvs, textures = _preview_texture(document, reader, attributes, pbr, len(points))
            meshes.append(
                TriangleMesh(
                    positions=[(float(p[0]), float(p[1]), float(p[2])) for p in points],
                    normals=[(float(n[0]), float(n[1]), float(n[2])) for n in normals],
                    indices=[int(i) for i in indices],
                    base_color=(float(color[0]), float(color[1]), float(color[2]), 1.0),
                    metallic=float(pbr.get("metallicFactor", 1.0)),
                    roughness=float(pbr.get("roughnessFactor", 1.0)),
                    uvs=uvs,
                    textures=textures,
                )
            )
    if not meshes:
        raise GlbError("GLB scene shows no geometry.")
    return meshes


def _vertex_normals(points: np.ndarray, indices: np.ndarray) -> np.ndarray:
    triangles = points[indices.reshape(-1, 3)]
    faces = np.cross(triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0])
    normals = np.zeros_like(points)
    np.add.at(normals, indices, np.repeat(faces, 3, axis=0))
    lengths = np.linalg.norm(normals, axis=1, keepdims=True)
    return np.where(lengths > 1e-12, normals / np.maximum(lengths, 1e-12), (0.0, 1.0, 0.0))


def _preview_texture(
    document: dict[str, Any],
    reader: _AccessorReader,
    attributes: dict[str, Any],
    pbr: dict[str, Any],
    count: int,
) -> tuple[list[tuple[float, float]] | None, SurfaceTextures | None]:
    image = _image_bytes(document, reader, pbr.get("baseColorTexture"))
    if image is None or "TEXCOORD_0" not in attributes:
        return None, None
    accessor = reader.accessor(attributes["TEXCOORD_0"])
    if accessor.get("componentType") != 5126 or accessor.get("type") != "VEC2":
        return None, None
    data, offset, stride = reader._view_bytes(accessor)
    stride = stride or 8
    if int(accessor.get("count", 0)) != count or offset + (count - 1) * stride + 8 > len(data):
        return None, None
    uvs: np.ndarray = np.ndarray(
        (count, 2), dtype="<f4", buffer=data, offset=offset, strides=(stride, 4)
    )
    # Only the colour is drawn, so the other two maps are left empty.
    return (
        [(float(u), float(v)) for u, v in uvs],
        SurfaceTextures(base_color=image[1], normal=b"", orm=b""),
    )


__all__ = [
    "EmbeddedTexture",
    "UP_AXES",
    "UnsupportedModelError",
    "extract_textures",
    "fit_glb",
    "read_meshes",
    "world_bounds",
]
