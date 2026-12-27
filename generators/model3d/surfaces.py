"""Tileable PBR textures computed with numpy: no weights, no downloads.

Each surface is a height field plus colour, roughness and metalness, all built
from functions that wrap at the tile edge. The same surface and seed always
give the same PNG bytes.
"""

from __future__ import annotations

import io

import numpy as np
from PIL import Image

from core.model3d import SurfaceTextures

#: "none" keeps the plain colour the 3D lane always had.
SURFACES: tuple[str, ...] = ("none", "brick", "stone", "wood", "metal", "grass", "fabric")
TEXTURE_SIZE = 512

Rgb = tuple[float, float, float]
_DEFAULT_COLORS: dict[str, Rgb] = {
    "brick": (0.58, 0.27, 0.20),
    "stone": (0.52, 0.51, 0.49),
    "wood": (0.52, 0.34, 0.19),
    "metal": (0.62, 0.64, 0.67),
    "grass": (0.27, 0.46, 0.15),
    "fabric": (0.34, 0.40, 0.58),
}


def _noise(rng: np.random.Generator, size: int, cells_x: int, cells_y: int) -> np.ndarray:
    """Smooth 0..1 noise that repeats every tile."""

    lattice = rng.random((cells_y, cells_x))
    xs = np.arange(size) * cells_x / size
    ys = np.arange(size) * cells_y / size
    x0, y0 = np.floor(xs).astype(int), np.floor(ys).astype(int)
    fx, fy = xs - x0, ys - y0
    fx, fy = fx * fx * (3 - 2 * fx), fy * fy * (3 - 2 * fy)
    x1, y1 = (x0 + 1) % cells_x, (y0 + 1) % cells_y
    top = lattice[np.ix_(y0, x0)] * (1 - fx) + lattice[np.ix_(y0, x1)] * fx
    bottom = lattice[np.ix_(y1, x0)] * (1 - fx) + lattice[np.ix_(y1, x1)] * fx
    return top * (1 - fy)[:, None] + bottom * fy[:, None]


def _fractal(
    rng: np.random.Generator, size: int, cells_x: int, cells_y: int, octaves: int = 4
) -> np.ndarray:
    total = np.zeros((size, size))
    weight = 0.0
    for octave in range(octaves):
        amplitude = 0.5**octave
        scale = 2**octave
        total += amplitude * _noise(
            rng, size, min(size, cells_x * scale), min(size, cells_y * scale)
        )
        weight += amplitude
    return total / weight


def _smoothstep(low: float, high: float, value: np.ndarray) -> np.ndarray:
    t = np.clip((value - low) / (high - low), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def _tinted(color: Rgb, brightness: np.ndarray) -> np.ndarray:
    return np.asarray(color)[None, None, :] * brightness[:, :, None]


def _blend(base: np.ndarray, color: Rgb, amount: np.ndarray) -> np.ndarray:
    return base * (1 - amount[:, :, None]) + np.asarray(color)[None, None, :] * amount[:, :, None]


#: colour (H, W, 3), height, roughness, metalness (H, W), and how deep the relief is
Layers = tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, float]


def _brick(rng: np.random.Generator, color: Rgb, size: int) -> Layers:
    rows, columns = 8, 4
    y, x = np.mgrid[0:size, 0:size] / size
    row = np.floor(y * rows).astype(int)
    shifted = x * columns + (row % 2) * 0.5
    column = np.floor(shifted).astype(int) % columns
    # Distance to the nearest edge, in units of a brick's height.
    edge = np.minimum(
        np.minimum(y * rows % 1, 1 - y * rows % 1),
        np.minimum(shifted % 1, 1 - shifted % 1) * rows / columns,
    )
    grain = _fractal(rng, size, 24, 24)
    face = _smoothstep(0.05, 0.13, edge + (grain - 0.5) * 0.05)
    tone = rng.uniform(0.75, 1.15, (rows, columns))[row, column]
    layer = _tinted(color, tone * (0.8 + 0.4 * grain))
    layer = _blend(layer, (0.60, 0.58, 0.54), 1 - face)
    height = face * (0.8 + 0.2 * grain) + (1 - face) * 0.15 * grain
    return layer, height, 0.78 + 0.15 * grain, np.zeros((size, size)), 5.0


def _stone(rng: np.random.Generator, color: Rgb, size: int) -> Layers:
    cells = 5
    y, x = np.mgrid[0:size, 0:size] * cells / size
    points = rng.uniform(0.15, 0.85, (cells, cells, 2))
    tones = rng.uniform(0.75, 1.15, (cells, cells))
    cell_x, cell_y = np.floor(x).astype(int), np.floor(y).astype(int)
    nearest: np.ndarray = np.full((size, size), np.inf)
    second: np.ndarray = np.full((size, size), np.inf)
    tone: np.ndarray = np.zeros((size, size))
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            cy, cx = (cell_y + dy) % cells, (cell_x + dx) % cells
            distance = np.hypot(
                cell_x + dx + points[cy, cx, 0] - x, cell_y + dy + points[cy, cx, 1] - y
            )
            closer = distance < nearest
            second = np.where(closer, nearest, np.minimum(second, distance))
            tone = np.where(closer, tones[cy, cx], tone)
            nearest = np.where(closer, distance, nearest)
    grain = _fractal(rng, size, 10, 10, octaves=5)
    face = _smoothstep(0.03, 0.22, second - nearest)
    layer = _tinted(color, tone * (0.7 + 0.6 * grain))
    layer = _blend(layer, (0.20, 0.19, 0.17), (1 - face) * 0.8)
    height = face * (0.65 + 0.35 * grain)
    return layer, height, 0.7 + 0.2 * grain, np.zeros((size, size)), 7.0


def _wood(rng: np.random.Generator, color: Rgb, size: int) -> Layers:
    planks = 4
    y, x = np.mgrid[0:size, 0:size] / size
    plank = np.floor(x * planks).astype(int)
    edge = np.minimum(x * planks % 1, 1 - x * planks % 1)
    # Each plank reads the same long-grained field at its own offset.
    offsets = rng.integers(0, size, planks)
    rows = (np.arange(size)[:, None] + offsets[plank[0]]) % size
    long_grain = _fractal(rng, size, 32, 2)[rows, np.arange(size)]
    warp = _fractal(rng, size, 8, 2)[rows, np.arange(size)]
    rings = 0.5 + 0.5 * np.sin(2 * np.pi * (x * 24 + warp * 5))
    grain = 0.55 * long_grain + 0.45 * rings
    gap = _smoothstep(0.01, 0.04, edge)
    tone = rng.uniform(0.82, 1.12, planks)[plank]
    layer = _tinted(color, tone * (0.72 + 0.5 * grain)) * (0.25 + 0.75 * gap)[:, :, None]
    return layer, gap * (0.85 + 0.15 * grain), 0.72 - 0.15 * grain, np.zeros((size, size)), 3.0


def _metal(rng: np.random.Generator, color: Rgb, size: int) -> Layers:
    panels = 2
    y, x = np.mgrid[0:size, 0:size] / size
    px, py = x * panels % 1, y * panels % 1
    edge = np.minimum(np.minimum(px, 1 - px), np.minimum(py, 1 - py))
    seam = _smoothstep(0.006, 0.022, edge)
    corner = np.hypot(np.minimum(px, 1 - px) - 0.08, np.minimum(py, 1 - py) - 0.08)
    rivet = 1 - _smoothstep(0.018, 0.03, corner)
    brushed = _noise(rng, size, 8, size // 2)
    wear = _fractal(rng, size, 5, 5)
    layer = _tinted(color, (0.82 + 0.14 * brushed + 0.12 * wear) * (0.3 + 0.7 * seam))
    rough = np.clip(0.28 + 0.12 * brushed + 0.25 * wear + 0.3 * (1 - seam), 0, 1)
    height = seam * 0.7 + rivet * 0.3 + brushed * 0.01
    return layer, height, rough, 0.35 + 0.65 * seam, 4.0


def _grass(rng: np.random.Generator, color: Rgb, size: int) -> Layers:
    blades = 0.5 * _noise(rng, size, 128, 40) + 0.5 * _noise(rng, size, 56, 112)
    patches = _fractal(rng, size, 4, 4)
    layer = _tinted(color, 0.45 + 0.8 * blades + 0.25 * patches)
    layer = _blend(layer, (0.50, 0.48, 0.20), _smoothstep(0.55, 0.85, patches) * 0.35)
    return layer, 0.8 * blades + 0.2 * patches, 0.85 + 0.1 * blades, np.zeros((size, size)), 4.0


def _fabric(rng: np.random.Generator, color: Rgb, size: int) -> Layers:
    threads = 32
    y, x = np.mgrid[0:size, 0:size] * threads / size
    over = (np.floor(x) + np.floor(y)).astype(int) % 2 == 0
    warp, weft = np.sin(np.pi * (x % 1)), np.sin(np.pi * (y % 1))
    height = np.where(over, warp * (0.6 + 0.4 * weft), weft * (0.6 + 0.4 * warp))
    fuzz = _fractal(rng, size, 48, 48, octaves=3)
    tone = (0.55 + 0.5 * height) * (0.85 + 0.3 * fuzz) * np.where(over, 1.0, 0.92)
    return _tinted(color, tone), height, 0.88 + 0.1 * fuzz, np.zeros((size, size)), 2.0


_BUILDERS = {
    "brick": _brick,
    "stone": _stone,
    "wood": _wood,
    "metal": _metal,
    "grass": _grass,
    "fabric": _fabric,
}


def _png(pixels: np.ndarray) -> bytes:
    buffer = io.BytesIO()
    data = np.clip(np.round(pixels * 255.0), 0, 255).astype(np.uint8)
    Image.fromarray(data).save(buffer, format="PNG")
    return buffer.getvalue()


def _normal_map(height: np.ndarray, strength: float) -> np.ndarray:
    # np.roll wraps, so the slope is continuous across the tile edge.
    dx = (np.roll(height, -1, axis=1) - np.roll(height, 1, axis=1)) * strength
    dy = (np.roll(height, -1, axis=0) - np.roll(height, 1, axis=0)) * strength
    # Rows run downwards while +Y points up, hence no minus on dy.
    normal = np.stack([-dx, dy, np.ones_like(height)], axis=-1)
    normal /= np.linalg.norm(normal, axis=-1, keepdims=True)
    return normal * 0.5 + 0.5


def build_surface(
    surface: str, *, seed: int, color: Rgb | None = None, size: int = TEXTURE_SIZE
) -> SurfaceTextures:
    """Compute one tileable texture set; ``color`` replaces the material's own."""

    builder = _BUILDERS.get(surface)
    if builder is None:
        raise ValueError(f"surface must be one of {', '.join(SURFACES)}.")
    rng = np.random.default_rng(seed)
    layer, height, roughness, metalness, relief = builder(
        rng, color or _DEFAULT_COLORS[surface], size
    )
    occlusion = 0.55 + 0.45 * np.clip(height, 0, 1)
    return SurfaceTextures(
        base_color=_png(np.clip(layer, 0, 1)),
        normal=_png(_normal_map(height, relief)),
        orm=_png(np.stack([occlusion, np.clip(roughness, 0, 1), metalness], axis=-1)),
    )


__all__ = ["SURFACES", "TEXTURE_SIZE", "build_surface"]
