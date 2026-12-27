"""Runs inside Blender: fewer triangles, distance versions, a collision hull.

Started by ``core.model3d.blender`` with a job file and an answer file. It must
not import anything from the Studio.
"""

import json
import math
import sys

import bpy  # type: ignore[import-not-found]
import bmesh  # type: ignore[import-not-found]  # after bpy, which provides it

#: Edges sharper than this stay visibly sharp after the shape is rebuilt.
_SHARP_ANGLE = math.radians(35)
#: Physics engines cap a convex shape at 255 corners; far fewer is faster.
_MAX_HULL_TRIANGLES = 120


def _mesh_objects():
    return [item for item in bpy.context.scene.objects if item.type == "MESH"]


def _triangles(mesh):
    return sum(len(face.vertices) - 2 for face in mesh.polygons)


def _welded(mesh):
    """A copy whose corners are joined, so reducing it opens no cracks.

    glTF splits a corner wherever its texture position or normal changes.
    """

    copy = mesh.copy()
    points = [vertex.co for vertex in copy.vertices]
    size = max(
        (max(p[axis] for p in points) - min(p[axis] for p in points) for axis in range(3)),
        default=0.0,
    )
    work = bmesh.new()
    work.from_mesh(copy)
    bmesh.ops.triangulate(work, faces=work.faces)
    bmesh.ops.remove_doubles(work, verts=work.verts, dist=size * 1e-6)
    work.to_mesh(copy)
    work.free()
    normals = copy.attributes.get("custom_normal")
    if normals is not None:
        copy.attributes.remove(normals)
    copy.shade_smooth()
    copy.set_sharp_from_angle(angle=_SHARP_ANGLE)
    return copy


def _reduce(item, mesh, ratio):
    """Put a reduced copy of ``mesh`` on ``item``."""

    item.data = mesh
    modifier = item.modifiers.new("reduce", "DECIMATE")
    modifier.ratio = ratio
    modifier.use_collapse_triangulate = True
    evaluated = item.evaluated_get(bpy.context.evaluated_depsgraph_get())
    reduced = bpy.data.meshes.new_from_object(
        evaluated, preserve_all_data_layers=True, depsgraph=bpy.context.evaluated_depsgraph_get()
    )
    item.modifiers.remove(modifier)
    item.data = reduced


def _export(path, *, selected=False):
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        use_selection=selected,
        export_yup=True,
        export_animations=False,
        export_cameras=False,
        export_lights=False,
    )


def _hull(points):
    work = bmesh.new()
    for point in points:
        work.verts.new(point)
    result = bmesh.ops.convex_hull(work, input=work.verts)
    spare = {item for item in result["geom_interior"] + result["geom_unused"]}
    bmesh.ops.delete(
        work, geom=[item for item in spare if isinstance(item, bmesh.types.BMVert)], context="VERTS"
    )
    bmesh.ops.triangulate(work, faces=work.faces)
    bmesh.ops.recalc_face_normals(work, faces=work.faces)
    mesh = bpy.data.meshes.new("Collision")
    work.to_mesh(mesh)
    work.free()
    return mesh


def _collision(path):
    points = [
        item.matrix_world @ vertex.co for item in _mesh_objects() for vertex in item.data.vertices
    ]
    mesh = _hull(points)
    if len(mesh.polygons) < 4:
        return None  # A flat sheet has no inside to collide with.
    item = bpy.data.objects.new("Collision", mesh)
    bpy.context.scene.collection.objects.link(item)
    if len(mesh.polygons) > _MAX_HULL_TRIANGLES:
        _reduce(item, mesh, _MAX_HULL_TRIANGLES / len(mesh.polygons))
        # Reducing can dent it; wrapping it again keeps it convex.
        item.data = _hull([vertex.co for vertex in item.data.vertices])
    bpy.ops.object.select_all(action="DESELECT")
    item.select_set(True)
    _export(path, selected=True)
    return _triangles(item.data)


def main(job_path, answer_path):
    with open(job_path, encoding="utf-8") as handle:
        job = json.load(handle)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=job["source"])
    items = _mesh_objects()
    before = sum(_triangles(item.data) for item in items)
    if not before:
        raise RuntimeError("The file has no triangles.")

    counts = {}
    if job.get("collision"):
        # Taken from the full shape, before anything is thrown away.
        counts["collision"] = _collision(job["collision"])
        hull = bpy.data.objects.get("Collision")
        if hull is not None and hull not in items:
            bpy.data.objects.remove(hull)
    levels = job["levels"]
    if levels:
        welded = {item: _welded(item.data) for item in items}
        for level in levels:
            for item in items:
                _reduce(item, welded[item], min(1.0, level["triangles"] / before))
            counts[level["role"]] = sum(_triangles(item.data) for item in items)
            _export(level["path"])
    with open(answer_path, "w", encoding="utf-8") as handle:
        json.dump({"before": before, "triangles": counts}, handle)


if __name__ == "__main__":
    main(*sys.argv[sys.argv.index("--") + 1 :])
