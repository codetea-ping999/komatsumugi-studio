"""Media-agnostic 3D helpers: an in-memory triangle mesh and GLB read/write."""

from .glb import (
    GlbError,
    SurfaceTextures,
    TriangleMesh,
    inspect_glb,
    read_container,
    write_container,
    write_container_bytes,
    write_glb,
)
from .scene import UnsupportedModelError, extract_textures, fit_glb, read_meshes, world_bounds

__all__ = [
    "GlbError",
    "SurfaceTextures",
    "TriangleMesh",
    "UnsupportedModelError",
    "extract_textures",
    "fit_glb",
    "inspect_glb",
    "read_container",
    "read_meshes",
    "world_bounds",
    "write_container",
    "write_container_bytes",
    "write_glb",
]
