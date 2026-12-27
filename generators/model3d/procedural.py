"""Procedural (no-weights) mesh builder and preview renderer.

This is the Phase 1 stand-in for a learned 3D model: it reads the prompt for a
shape word and a colour word, builds a clean watertight primitive, and renders
a shaded still with Pillow. Output quality is intentionally modest; the point
is that a ``3d`` job produces a real, valid GLB plus a preview with zero model
weights installed, exactly like the storyboard video runtime does for video.
"""

from __future__ import annotations

import colorsys
import hashlib
import math
from collections.abc import Callable, Sequence
import io

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

from core.model3d import SurfaceTextures, TriangleMesh

Vec3 = tuple[float, float, float]

SHAPES: tuple[str, ...] = ("box", "sphere", "cylinder", "cone", "torus", "crystal")
DETAIL_SEGMENTS: dict[str, int] = {"low": 12, "medium": 24, "high": 48}

# Keyword -> shape. Checked in order, first hit wins, so more specific words
# come first. Japanese and English, matched as substrings of the lowercased
# prompt. Single kanji that commonly appear inside unrelated words (木 in 木製)
# are left out.
_SHAPE_KEYWORDS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("torus", ("torus", "donut", "doughnut", "ring", "ドーナツ", "リング", "輪")),
    ("crystal", ("crystal", "gem", "jewel", "diamond", "宝石", "クリスタル", "結晶", "水晶")),
    (
        "cone",
        ("cone", "pyramid", "spire", "tree", "mountain", "円錐", "ピラミッド", "山", "ツリー"),
    ),
    (
        "cylinder",
        ("cylinder", "pillar", "column", "can", "tower", "barrel", "円柱", "柱", "塔", "缶", "樽"),
    ),
    ("sphere", ("sphere", "ball", "orb", "planet", "globe", "球", "ボール", "惑星", "玉")),
    (
        "box",
        ("box", "cube", "block", "crate", "brick", "箱", "立方体", "ブロック", "キューブ", "木箱"),
    ),
)

_COLOR_KEYWORDS: tuple[tuple[tuple[float, float, float], tuple[str, ...]], ...] = (
    ((0.75, 0.77, 0.80), ("silver", "steel", "metal", "銀", "鋼", "金属")),
    ((0.83, 0.69, 0.22), ("gold", "golden", "金")),
    ((0.80, 0.16, 0.16), ("red", "crimson", "赤", "紅")),
    ((0.95, 0.50, 0.12), ("orange", "オレンジ", "橙")),
    ((0.95, 0.82, 0.20), ("yellow", "黄")),
    ((0.20, 0.65, 0.32), ("green", "emerald", "緑", "翠")),
    ((0.18, 0.40, 0.85), ("blue", "sapphire", "青", "蒼")),
    ((0.52, 0.30, 0.82), ("purple", "violet", "紫")),
    ((0.95, 0.52, 0.72), ("pink", "ピンク", "桃")),
    ((0.95, 0.95, 0.93), ("white", "白")),
    ((0.10, 0.10, 0.12), ("black", "黒")),
    ((0.45, 0.30, 0.18), ("wood", "wooden", "brown", "木製", "茶")),
)

_MATERIAL_WORDS = frozenset({"steel", "metal", "鋼", "wood", "wooden", "木製"})
_METALLIC_WORDS = ("gold", "silver", "steel", "metal", "chrome", "金", "銀", "鋼", "金属")


def prompt_hash(prompt: str, seed: int | None) -> int:
    """A stable number standing for this prompt and seed."""

    digest = hashlib.sha256(f"{seed}:{prompt}".encode("utf-8")).digest()
    return int.from_bytes(digest[:8], "big")


def shape_named_in(prompt: str) -> str | None:
    """Return the shape a prompt names, or None when it names none we can build."""

    lowered = prompt.lower()
    for shape, words in _SHAPE_KEYWORDS:
        if any(word in lowered for word in words):
            return shape
    return None


def choose_shape(prompt: str, seed: int | None, requested: str | None = None) -> str:
    """Pick a shape: an explicit request wins, then a prompt keyword, then the seed."""

    if requested:
        if requested not in SHAPES:
            raise ValueError(f"Unknown shape {requested!r}; expected one of {', '.join(SHAPES)}.")
        return requested
    named = shape_named_in(prompt)
    if named is not None:
        return named
    return SHAPES[prompt_hash(prompt, seed) % len(SHAPES)]


def color_named_in(
    prompt: str, *, materials: bool = True
) -> tuple[float, float, float] | None:
    """Return the colour a prompt names, or None when it names none.

    With ``materials=False``, words such as "steel" or "wooden" do not count as
    a colour: a texture already knows what its own material looks like.
    """

    lowered = prompt.lower()
    if not materials:
        lowered = lowered.replace("金属", "")  # contains the character for gold
    for color, words in _COLOR_KEYWORDS:
        if any(
            word in lowered for word in words if materials or word not in _MATERIAL_WORDS
        ):
            return color
    return None


def choose_material(
    prompt: str, seed: int | None
) -> tuple[tuple[float, float, float, float], float, float]:
    """Return (base colour RGBA, metallic, roughness) from the prompt."""

    lowered = prompt.lower()
    rgb = color_named_in(prompt)
    if rgb is None:
        hue = (prompt_hash(prompt, seed) % 360) / 360.0
        rgb = colorsys.hsv_to_rgb(hue, 0.55, 0.85)
    metallic = 0.85 if any(word in lowered for word in _METALLIC_WORDS) else 0.05
    roughness = 0.3 if metallic > 0.5 else 0.6
    return (rgb[0], rgb[1], rgb[2], 1.0), metallic, roughness


# -- geometry ---------------------------------------------------------------


def _sub(a: Vec3, b: Vec3) -> Vec3:
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def _cross(a: Vec3, b: Vec3) -> Vec3:
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def _normalize(v: Vec3) -> Vec3:
    length = math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
    if length <= 1e-12:
        return (0.0, 1.0, 0.0)
    return (v[0] / length, v[1] / length, v[2] / length)


def _smooth_normals(positions: Sequence[Vec3], indices: Sequence[int]) -> list[Vec3]:
    sums = [[0.0, 0.0, 0.0] for _ in positions]
    for start in range(0, len(indices), 3):
        ia, ib, ic = indices[start : start + 3]
        face = _cross(_sub(positions[ib], positions[ia]), _sub(positions[ic], positions[ia]))
        for index in (ia, ib, ic):
            sums[index][0] += face[0]
            sums[index][1] += face[1]
            sums[index][2] += face[2]
    return [_normalize((s[0], s[1], s[2])) for s in sums]


def _flat(
    positions: Sequence[Vec3], indices: Sequence[int]
) -> tuple[list[Vec3], list[Vec3], list[int]]:
    out_positions: list[Vec3] = []
    out_normals: list[Vec3] = []
    for start in range(0, len(indices), 3):
        a, b, c = (positions[i] for i in indices[start : start + 3])
        normal = _normalize(_cross(_sub(b, a), _sub(c, a)))
        out_positions.extend((a, b, c))
        out_normals.extend((normal, normal, normal))
    return out_positions, out_normals, list(range(len(out_positions)))


def _box(_segments: int) -> tuple[list[Vec3], list[int], bool]:
    h = 0.5
    corners = [
        (-h, -h, -h),
        (h, -h, -h),
        (h, h, -h),
        (-h, h, -h),
        (-h, -h, h),
        (h, -h, h),
        (h, h, h),
        (-h, h, h),
    ]
    faces = [
        (4, 5, 6, 7),
        (1, 0, 3, 2),
        (5, 1, 2, 6),
        (0, 4, 7, 3),
        (7, 6, 2, 3),
        (0, 1, 5, 4),
    ]
    indices: list[int] = []
    for a, b, c, d in faces:
        indices.extend((a, b, c, a, c, d))
    return corners, indices, True


def _sphere(segments: int) -> tuple[list[Vec3], list[int], bool]:
    rings = max(6, segments // 2)
    positions: list[Vec3] = []
    for ring in range(rings + 1):
        phi = math.pi * ring / rings
        for seg in range(segments + 1):
            theta = 2 * math.pi * seg / segments
            positions.append(
                (
                    0.5 * math.sin(phi) * math.cos(theta),
                    0.5 * math.cos(phi),
                    0.5 * math.sin(phi) * math.sin(theta),
                )
            )
    indices: list[int] = []
    row = segments + 1
    for ring in range(rings):
        for seg in range(segments):
            a = ring * row + seg
            b = a + row
            if ring != 0:
                indices.extend((a, a + 1, b))
            if ring != rings - 1:
                indices.extend((a + 1, b + 1, b))
    return positions, indices, False


def _lathe_caps(
    segments: int,
    bottom_radius: float,
    top_radius: float,
) -> tuple[list[Vec3], list[int], bool]:
    """Cylinder/cone side with separate cap vertices so caps stay flat-shaded."""

    positions: list[Vec3] = []
    indices: list[int] = []
    y0, y1 = -0.5, 0.5
    ring = [
        (math.cos(2 * math.pi * s / segments), math.sin(2 * math.pi * s / segments))
        for s in range(segments)
    ]

    side_start = len(positions)
    for cx, cz in ring:
        positions.append((bottom_radius * cx, y0, bottom_radius * cz))
        positions.append((top_radius * cx, y1, top_radius * cz))
    for s in range(segments):
        b0 = side_start + 2 * s
        t0 = b0 + 1
        b1 = side_start + 2 * ((s + 1) % segments)
        t1 = b1 + 1
        if top_radius > 0:
            indices.extend((b0, t0, t1, b0, t1, b1))
        else:
            indices.extend((b0, t0, b1))

    bottom_center = len(positions)
    positions.append((0.0, y0, 0.0))
    bottom_ring = len(positions)
    positions.extend((bottom_radius * cx, y0, bottom_radius * cz) for cx, cz in ring)
    for s in range(segments):
        indices.extend((bottom_center, bottom_ring + s, bottom_ring + (s + 1) % segments))

    if top_radius > 0:
        top_center = len(positions)
        positions.append((0.0, y1, 0.0))
        top_ring = len(positions)
        positions.extend((top_radius * cx, y1, top_radius * cz) for cx, cz in ring)
        for s in range(segments):
            indices.extend((top_center, top_ring + (s + 1) % segments, top_ring + s))
    return positions, indices, False


def _cylinder(segments: int) -> tuple[list[Vec3], list[int], bool]:
    return _lathe_caps(segments, 0.4, 0.4)


def _cone(segments: int) -> tuple[list[Vec3], list[int], bool]:
    return _lathe_caps(segments, 0.5, 0.0)


def _torus(segments: int) -> tuple[list[Vec3], list[int], bool]:
    major, minor = 0.36, 0.14
    tube = max(8, segments // 2)
    positions: list[Vec3] = []
    for i in range(segments):
        u = 2 * math.pi * i / segments
        for j in range(tube):
            v = 2 * math.pi * j / tube
            r = major + minor * math.cos(v)
            positions.append((r * math.cos(u), minor * math.sin(v), r * math.sin(u)))
    indices: list[int] = []
    for i in range(segments):
        for j in range(tube):
            a = i * tube + j
            b = ((i + 1) % segments) * tube + j
            c = ((i + 1) % segments) * tube + (j + 1) % tube
            d = i * tube + (j + 1) % tube
            indices.extend((a, d, c, a, c, b))
    return positions, indices, False


def _crystal(segments: int) -> tuple[list[Vec3], list[int], bool]:
    sides = max(5, min(12, segments // 3))
    positions: list[Vec3] = [(0.0, 0.5, 0.0), (0.0, -0.5, 0.0)]
    for s in range(sides):
        angle = 2 * math.pi * s / sides
        positions.append((0.32 * math.cos(angle), 0.08, 0.32 * math.sin(angle)))
    indices: list[int] = []
    for s in range(sides):
        a = 2 + s
        b = 2 + (s + 1) % sides
        indices.extend((0, b, a, 1, a, b))
    return positions, indices, True


_BUILDERS: dict[str, Callable[[int], tuple[list[Vec3], list[int], bool]]] = {
    "box": _box,
    "sphere": _sphere,
    "cylinder": _cylinder,
    "cone": _cone,
    "torus": _torus,
    "crystal": _crystal,
}


def build_mesh(
    shape: str,
    *,
    segments: int,
    size: float,
    base_color: tuple[float, float, float, float],
    metallic: float,
    roughness: float,
) -> TriangleMesh:
    """Build a shape centred on the origin, resting its longest side at ``size`` metres."""

    builder = _BUILDERS.get(shape)
    if builder is None:
        raise ValueError(f"Unknown shape {shape!r}.")
    positions, indices, flat = builder(segments)
    positions = [(x * size, y * size, z * size) for x, y, z in positions]
    if flat:
        positions, normals, indices = _flat(positions, indices)
    else:
        normals = _smooth_normals(positions, indices)
    return TriangleMesh(
        positions=positions,
        normals=normals,
        indices=indices,
        base_color=base_color,
        metallic=metallic,
        roughness=roughness,
        name=shape,
    )


def apply_surface(mesh: TriangleMesh, textures: SurfaceTextures, *, tile_m: float) -> TriangleMesh:
    """Wrap ``mesh`` in tileable textures, one repeat every ``tile_m`` metres.

    Each triangle is projected along the axis it faces most (box projection),
    which works for any shape without unwrapping. Triangles stop sharing
    vertices because neighbours may be projected along different axes; normals
    are kept, so smooth shapes still look smooth.
    """

    positions = [mesh.positions[i] for i in mesh.indices]
    normals = [mesh.normals[i] for i in mesh.indices]
    uvs: list[tuple[float, float]] = []
    for start in range(0, len(positions), 3):
        a, b, c = positions[start : start + 3]
        face = _cross(_sub(b, a), _sub(c, a))
        axis = max(range(3), key=lambda k: abs(face[k]))
        sign = 1.0 if face[axis] >= 0 else -1.0
        for x, y, z in (a, b, c):
            # Right-hand and up directions as seen from outside, so text or
            # planks are never mirrored. glTF counts v downwards.
            if axis == 0:
                u, v = -z * sign, y
            elif axis == 1:
                u, v = x, -z * sign
            else:
                u, v = x * sign, y
            uvs.append((u / tile_m + 0.5, 0.5 - v / tile_m))
    return TriangleMesh(
        positions=positions,
        normals=normals,
        indices=list(range(len(positions))),
        base_color=(1.0, 1.0, 1.0, 1.0),
        metallic=1.0,
        roughness=1.0,
        name=mesh.name,
        extras=dict(mesh.extras),
        uvs=uvs,
        textures=textures,
    )


# -- preview ----------------------------------------------------------------


def _load_color_map(data: bytes) -> np.ndarray:
    with Image.open(io.BytesIO(data)) as image:
        image.thumbnail((1024, 1024))
        return np.asarray(image.convert("RGB"), dtype=np.float32) / 255.0


def _draw_textured(
    canvas: np.ndarray,
    points: Sequence[tuple[float, float]],
    uvs: Sequence[tuple[float, float]],
    texture: np.ndarray,
    tint: Sequence[float],
    shade: float,
    highlight: float,
) -> None:
    """Fill one triangle of ``canvas`` (H, W, 3 bytes) from a repeating texture."""

    (x0, y0), (x1, y1), (x2, y2) = points
    area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
    if abs(area) < 1e-9:
        return
    height, width = canvas.shape[:2]
    left, right = max(0, math.floor(min(x0, x1, x2))), min(width, math.ceil(max(x0, x1, x2)) + 1)
    top, bottom = max(0, math.floor(min(y0, y1, y2))), min(height, math.ceil(max(y0, y1, y2)) + 1)
    if left >= right or top >= bottom:
        return
    px, py = np.meshgrid(np.arange(left, right), np.arange(top, bottom))
    w1 = ((px - x0) * (y2 - y0) - (x2 - x0) * (py - y0)) / area
    w2 = ((x1 - x0) * (py - y0) - (px - x0) * (y1 - y0)) / area
    w0 = 1.0 - w1 - w2
    # A pixel of slack closes the hairline gaps between neighbours.
    slack = -1.0 / max(1.0, math.sqrt(abs(area)))
    inside = (w0 >= slack) & (w1 >= slack) & (w2 >= slack)
    if not inside.any():
        return
    w0, w1, w2 = w0[inside], w1[inside], w2[inside]
    u = w0 * uvs[0][0] + w1 * uvs[1][0] + w2 * uvs[2][0]
    v = w0 * uvs[0][1] + w1 * uvs[1][1] + w2 * uvs[2][1]
    rows, columns = texture.shape[:2]
    color = texture[
        np.floor(v * rows).astype(int) % rows, np.floor(u * columns).astype(int) % columns
    ]
    lit = (color * np.asarray(tint, dtype=np.float32) * shade + highlight) * 255.0
    canvas[py[inside], px[inside]] = np.clip(lit, 0, 255).astype(np.uint8)


def render_preview(
    mesh: TriangleMesh | Sequence[TriangleMesh],
    *,
    size: int = 512,
    background: tuple[int, int, int] = (24, 26, 34),
) -> Image.Image:
    """Render a flat-shaded three-quarter view of one or more meshes on the CPU."""

    meshes = [mesh] if isinstance(mesh, TriangleMesh) else list(mesh)

    supersample = 2
    canvas_size = size * supersample
    image = Image.new("RGB", (canvas_size, canvas_size), background)
    draw = ImageDraw.Draw(image)

    # Soft vertical gradient behind the object.
    top = tuple(min(255, c + 22) for c in background)
    for y in range(canvas_size):
        t = y / max(1, canvas_size - 1)
        color = tuple(int(top[i] * (1 - t) + background[i] * t) for i in range(3))
        draw.line([(0, y), (canvas_size, y)], fill=color)

    yaw, pitch = math.radians(35.0), math.radians(-24.0)
    cy, sy, cp, sp = math.cos(yaw), math.sin(yaw), math.cos(pitch), math.sin(pitch)

    def to_view(p: Vec3) -> Vec3:
        x = cy * p[0] - sy * p[2]
        z = sy * p[0] + cy * p[2]
        y = cp * p[1] - sp * z
        z2 = sp * p[1] + cp * z
        return (x, y, z2)

    views = [[to_view(p) for p in part.positions] for part in meshes]
    xs = [v[0] for view in views for v in view]
    ys = [v[1] for view in views for v in view]
    extent = max(max(xs) - min(xs), max(ys) - min(ys), 1e-6)
    scale = canvas_size * 0.62 / extent
    mid_x = (max(xs) + min(xs)) / 2
    mid_y = (max(ys) + min(ys)) / 2
    center = canvas_size / 2

    def project(v: Vec3) -> tuple[float, float]:
        return (
            center + (v[0] - mid_x) * scale,
            center - (v[1] - mid_y) * scale + canvas_size * 0.02,
        )

    # Ground shadow.
    shadow = Image.new("L", (canvas_size, canvas_size), 0)
    shadow_draw = ImageDraw.Draw(shadow)
    base_y = center + (max(ys) - min(ys)) * scale / 2 + canvas_size * 0.03
    half_w = (max(xs) - min(xs)) * scale * 0.55
    shadow_draw.ellipse(
        [center - half_w, base_y - half_w * 0.16, center + half_w, base_y + half_w * 0.16],
        fill=120,
    )
    shadow = shadow.filter(ImageFilter.GaussianBlur(canvas_size * 0.02))
    image.paste((8, 8, 12), (0, 0), shadow)
    draw = ImageDraw.Draw(image)

    light = _normalize((-0.4, 0.75, 0.55))
    half = _normalize((light[0], light[1], light[2] + 1.0))
    # (depth, screen points, shade, highlight, mesh index, first index)
    triangles: list[tuple[float, list[tuple[float, float]], float, float, int, int]] = []
    for number, part in enumerate(meshes):
        view = views[number]
        specular_strength = 0.35 if part.metallic > 0.5 and part.textures is None else 0.12
        for start in range(0, len(part.indices), 3):
            ia, ib, ic = part.indices[start : start + 3]
            a, b, c = view[ia], view[ib], view[ic]
            normal = _normalize(_cross(_sub(b, a), _sub(c, a)))
            if normal[2] >= 0:  # facing away from a camera looking down -z
                continue
            # Shade with the smooth vertex normals averaged over the face.
            n = _normalize(
                tuple(  # type: ignore[arg-type]
                    part.normals[ia][k] + part.normals[ib][k] + part.normals[ic][k]
                    for k in range(3)
                )
            )
            n_view = to_view(n)
            diffuse = max(0.0, n_view[0] * light[0] + n_view[1] * light[1] - n_view[2] * light[2])
            spec = max(0.0, n_view[0] * half[0] + n_view[1] * half[1] - n_view[2] * half[2]) ** 24
            triangles.append(
                (
                    (a[2] + b[2] + c[2]) / 3,
                    [project(a), project(b), project(c)],
                    0.36 + 0.64 * diffuse,
                    spec * specular_strength,
                    number,
                    start,
                )
            )

    # Painter's algorithm: farthest first. The camera looks down -z, so larger
    # z is farther away.
    triangles.sort(key=lambda item: -item[0])
    color_maps = [
        _load_color_map(part.textures.base_color) if part.textures and part.uvs else None
        for part in meshes
    ]
    canvas = np.array(image) if any(item is not None for item in color_maps) else None
    for _depth, points, shade, highlight, number, start in triangles:
        part = meshes[number]
        base = part.base_color
        texture = color_maps[number]
        if canvas is not None:
            corners = part.indices[start : start + 3]
            uvs = part.uvs if texture is not None and part.uvs is not None else None
            _draw_textured(
                canvas,
                points,
                [uvs[i] for i in corners] if uvs is not None else [(0.0, 0.0)] * 3,
                texture if texture is not None else np.ones((1, 1, 3), dtype=np.float32),
                base[:3],
                shade,
                highlight,
            )
            continue
        color = tuple(
            int(max(0, min(255, (base[k] * shade + highlight) * 255))) for k in range(3)
        )
        draw.polygon(points, fill=color, outline=color)
    if canvas is not None:
        image = Image.fromarray(canvas)

    return image.resize((size, size), Image.Resampling.LANCZOS)


__all__ = [
    "DETAIL_SEGMENTS",
    "SHAPES",
    "apply_surface",
    "build_mesh",
    "choose_material",
    "choose_shape",
    "color_named_in",
    "prompt_hash",
    "shape_named_in",
    "render_preview",
]
