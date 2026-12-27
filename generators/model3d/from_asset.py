"""3D tasks that start from something already in the library.

``finish-3d`` is computed here and ``optimize-3d`` by the Blender installed on
this computer. The other tasks (image to 3D, texturing,
rigging, motion) are handed to a separate local program through
:mod:`core.models.local_tools`; until its manifest is enabled they are refused.
"""

from __future__ import annotations

import math
from pathlib import Path
import shutil
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from core.assets import Asset, AssetRepository
from core.jobs.context import GenerationCancelled
from core.model3d import GlbError, fit_glb, inspect_glb, read_container, read_meshes
from core.model3d.blender import BlenderError, find_blender, require_blender, run_blender_script
from core.model3d.scene import UP_AXES
from core.models import ModelManifest, ModelService
from core.models.local_tools import LOCAL_TOOL_TASKS, LocalToolClient
from core.quality import evaluate_model3d_output
from core.schemas import GenerationRequest, GenerationResult
from generators.base import BaseGenerator
from generators.common import safe_is_cancelled

from .procedural import render_preview

if TYPE_CHECKING:
    from core.jobs.context import GenerationContext

FINISH_TASK_TYPE = "finish-3d"
OPTIMIZE_TASK_TYPE = "optimize-3d"
#: Below this a shape falls apart instead of getting lighter.
MIN_TARGET_TRIANGLES = 100
MAX_TARGET_TRIANGLES = 1_000_000
#: Versions for further away, as a share of the reduced model.
_DISTANCE_LEVELS = (("lod1", 0.5), ("lod2", 0.25))
_BLENDER_TIMEOUT_SECONDS = 900.0
_OPTIMIZE_SCRIPT = Path(__file__).parent / "blender_scripts" / "optimize.py"
MIN_HEIGHT_M = 0.01
MAX_HEIGHT_M = 100.0
_PREVIEW_SIZE = 512
#: The CPU preview is plain Python per triangle; past this it takes too long.
_MAX_PREVIEW_TRIANGLES = 60_000
_IMAGE_SUFFIXES = frozenset({".png", ".jpg", ".jpeg", ".webp"})
_GLTF_SUFFIXES = frozenset({".glb"})
_CANCELLATION_POLL_SECONDS = 0.1


def _number(params: dict[str, Any], key: str, default: float | None = None) -> float:
    value = params.get(key, default)
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"{key} must be a number.")
    return float(value)


class FromAssetGenerator(BaseGenerator):
    """Shared input lookup, output files and result shape."""

    task_type: str
    input_media_type: str

    def __init__(self, asset_repository: AssetRepository | None, output_dir: str | Path) -> None:
        self.asset_repository = asset_repository
        self.output_dir = Path(output_dir)

    def validate_request(self, request: GenerationRequest) -> None:
        if request.media_type != "3d":
            raise ValueError(f"{self.task_type} only supports 3d requests.")
        if request.output_format and request.output_format.lower() != "glb":
            raise ValueError("3D generation supports glb output only.")
        input_id = request.params.get("input_asset_id")
        if not isinstance(input_id, str) or not input_id:
            raise ValueError("input_asset_id is required.")

    def prepare(self, request: GenerationRequest) -> None:
        self.output_dir.mkdir(parents=True, exist_ok=True)

    def cleanup(self, request: GenerationRequest) -> None:
        return None

    def resolve_input(self, request: GenerationRequest) -> tuple[Asset, Path]:
        """The library item to work on, checked to exist and to be the right kind."""

        input_id = str(request.params["input_asset_id"])
        asset = self.asset_repository.get(input_id) if self.asset_repository else None
        if asset is None:
            raise ValueError("The item to work on is no longer in the library.")
        path = Path(asset.path)
        allowed = _IMAGE_SUFFIXES if self.input_media_type == "image" else _GLTF_SUFFIXES
        if asset.media_type != self.input_media_type or path.suffix.lower() not in allowed:
            raise ValueError(f"{self.task_type} needs a {self.input_media_type} item to work on.")
        if not path.is_file():
            raise ValueError("The file of the item to work on is missing.")
        return asset, path

    def _render(self, glb_path: Path, preview_path: Path, source: Asset) -> bool:
        """Draw a still, or reuse the source's picture when the file is too heavy."""

        try:
            meshes = read_meshes(glb_path, max_triangles=_MAX_PREVIEW_TRIANGLES)
            render_preview(meshes, size=_PREVIEW_SIZE).save(preview_path, format="PNG")
            return True
        except (GlbError, OSError, ValueError):
            preview_path.unlink(missing_ok=True)
        previous = Path(source.preview_path or "")
        if previous.suffix.lower() != ".png" or not previous.is_file():
            return False
        shutil.copyfile(previous, preview_path)
        return True

    def _finish_result(
        self,
        request: GenerationRequest,
        context: "GenerationContext | None",
        *,
        output_id: str,
        glb_path: Path,
        source: Asset,
        model: dict[str, Any],
        params: dict[str, Any],
        provenance: dict[str, Any],
        companions: list[dict[str, Any]] | None = None,
    ) -> GenerationResult:
        preview_path = self.output_dir / f"{output_id}_preview.png"
        try:
            quality_report, model3d_metadata = evaluate_model3d_output(glb_path)
            validation = model3d_metadata["validation"]
            # Compressed files are valid but unreadable here; only a file with
            # nothing in it is refused.
            if not model3d_metadata["primitive_count"]:
                raise ValueError(f"The 3D file is empty: {validation}")
            has_preview = self._render(glb_path, preview_path, source)
            cancelled, probe_error = safe_is_cancelled(context)
            if probe_error is not None:
                raise probe_error
            if cancelled:
                raise GenerationCancelled()
        except BaseException:
            glb_path.unlink(missing_ok=True)
            preview_path.unlink(missing_ok=True)
            raise
        return GenerationResult(
            job_id=output_id,
            status="succeeded",
            outputs=[str(glb_path)],
            previews=[str(preview_path)] if has_preview else [],
            metadata={
                "stub": False,
                "generator": self.__class__.__name__,
                "media_type": request.media_type,
                "task_type": self.task_type,
                "prompt": request.prompt,
                "requested_model_id": request.model_id.strip() or None,
                **model,
                "output_format": "glb",
                "params": params,
                "seed": request.seed,
                "model3d": model3d_metadata,
                "provenance": {
                    "input_asset_id": source.id,
                    "input_model_id": source.used_model_id,
                    "seed": request.seed,
                    **provenance,
                },
                "quality_report": quality_report,
                **({"companions": companions} if companions else {}),
            },
            error_message=None,
        )


class Model3DFinishGenerator(FromAssetGenerator):
    """Give a model a real height, stand it up, and put it on the floor."""

    task_type = FINISH_TASK_TYPE
    input_media_type = "3d"

    def validate_request(self, request: GenerationRequest) -> None:
        super().validate_request(request)
        height = _number(request.params, "height_m")
        if not MIN_HEIGHT_M <= height <= MAX_HEIGHT_M:
            raise ValueError(
                f"height_m must be between {MIN_HEIGHT_M} and {MAX_HEIGHT_M:g} metres."
            )
        if request.params.get("up_axis", "y") not in UP_AXES:
            raise ValueError(f"up_axis must be one of {', '.join(UP_AXES)}.")
        _number(request.params, "yaw_degrees", 0.0)

    def generate(
        self,
        request: GenerationRequest,
        context: "GenerationContext | None" = None,
    ) -> GenerationResult:
        source, source_path = self.resolve_input(request)
        settings = {
            "height_m": _number(request.params, "height_m"),
            "up_axis": str(request.params.get("up_axis", "y")),
            "yaw_degrees": _number(request.params, "yaw_degrees", 0.0),
        }
        output_id = uuid4().hex
        glb_path = self.output_dir / f"{output_id}.glb"
        fit_glb(source_path, glb_path, **settings)  # type: ignore[arg-type]
        return self._finish_result(
            request,
            context,
            output_id=output_id,
            glb_path=glb_path,
            source=source,
            # The shape is still the source model's work, so its name (and
            # licence, in a game pack) carries over.
            model={"model_id": source.used_model_id},
            params={**request.params, **settings},
            provenance={"source": "finish", "pipeline": ["fit", "preview_render"]},
        )


class Model3DOptimizeGenerator(FromAssetGenerator):
    """Make a model lighter for a game, with the extra shapes engines ask for."""

    task_type = OPTIMIZE_TASK_TYPE
    input_media_type = "3d"

    def validate_request(self, request: GenerationRequest) -> None:
        super().validate_request(request)
        target = request.params.get("target_triangles")
        if (
            isinstance(target, bool)
            or not isinstance(target, int)
            or not MIN_TARGET_TRIANGLES <= target <= MAX_TARGET_TRIANGLES
        ):
            raise ValueError(
                f"target_triangles must be a whole number between {MIN_TARGET_TRIANGLES} "
                f"and {MAX_TARGET_TRIANGLES}."
            )
        for key in ("distance_levels", "collision"):
            if not isinstance(request.params.get(key, False), bool):
                raise ValueError(f"{key} must be true or false.")

    def resolve_input(self, request: GenerationRequest) -> tuple[Asset, Path]:
        source, path = super().resolve_input(request)
        try:
            document, _ = read_container(path)
        except OSError as exc:
            raise ValueError("The file of the item to work on cannot be read.") from exc
        moves = document.get("skins") or document.get("animations")
        meshes = document.get("meshes")
        morphs = isinstance(meshes, list) and any(
            isinstance(primitive, dict) and primitive.get("targets")
            for mesh in meshes
            if isinstance(mesh, dict)
            for primitive in mesh.get("primitives") or []
        )
        if moves or morphs:
            raise ValueError("A model with a skeleton or movement cannot be made lighter.")
        try:
            require_blender()
        except BlenderError as exc:
            raise ValueError(str(exc)) from exc
        return source, path

    def generate(
        self,
        request: GenerationRequest,
        context: "GenerationContext | None" = None,
    ) -> GenerationResult:
        source, source_path = self.resolve_input(request)
        target = int(request.params["target_triangles"])
        before = inspect_glb(source_path).triangle_count
        reduces = target < before
        base = min(target, before)
        levels = [
            (role, int(base * share))
            for role, share in _DISTANCE_LEVELS
            if request.params.get("distance_levels") and base * share >= MIN_TARGET_TRIANGLES
        ]
        collision = bool(request.params.get("collision"))
        if not (reduces or levels or collision):
            raise ValueError(f"This model already has only {before} triangles.")

        output_id = uuid4().hex
        folder = self.output_dir.resolve()
        glb_path = self.output_dir / f"{output_id}.glb"
        files = {role: folder / f"{output_id}_{role}.glb" for role, _ in levels}
        if collision:
            files["collision"] = folder / f"{output_id}_collision.glb"
        job: dict[str, Any] = {
            "source": str(source_path.resolve()),
            "collision": str(files["collision"]) if collision else None,
            "levels": [
                {"role": role, "path": str(files[role]), "triangles": triangles}
                for role, triangles in levels
            ],
        }
        if reduces:
            job["levels"].insert(
                0, {"role": "main", "path": str(glb_path.resolve()), "triangles": target}
            )
        else:
            # Nothing to take away, so the file stays exactly as it was.
            shutil.copyfile(source_path, glb_path)
        try:
            run_blender_script(
                _OPTIMIZE_SCRIPT,
                job,
                timeout_seconds=_BLENDER_TIMEOUT_SECONDS,
                checkpoint=context.raise_if_cancelled if context is not None else None,
            )
            companions = [
                {
                    "role": role,
                    "file": path.name,
                    "triangle_count": inspect_glb(path).triangle_count,
                }
                for role, path in files.items()
                # A flat sheet has no collision shape.
                if path.is_file()
            ]
            return self._finish_result(
                request,
                context,
                output_id=output_id,
                glb_path=glb_path,
                source=source,
                model={"model_id": source.used_model_id},
                params=dict(request.params),
                provenance={
                    "source": "blender",
                    "blender_version": find_blender().version,
                    "input_triangle_count": before,
                    "pipeline": ["reduce" if reduces else "copy", *files, "preview_render"],
                },
                companions=companions,
            )
        except BaseException:
            for path in (glb_path, *files.values()):
                path.unlink(missing_ok=True)
            raise


class Model3DToolGenerator(FromAssetGenerator):
    """Hand one task to the local program its manifest points at."""

    def __init__(
        self,
        model_service: ModelService,
        asset_repository: AssetRepository | None,
        output_dir: str | Path,
        *,
        task_type: str,
    ) -> None:
        super().__init__(asset_repository, output_dir)
        self.model_service = model_service
        self.task_type = task_type
        self.input_media_type = LOCAL_TOOL_TASKS[task_type]

    def generate(
        self,
        request: GenerationRequest,
        context: "GenerationContext | None" = None,
    ) -> GenerationResult:
        source, source_path = self.resolve_input(request)
        # The runtime is only an address. Read it and let go, so a long external
        # run never holds the Studio's own model slot.
        with self.model_service.acquire_runtime(
            request.model_id.strip() or None,
            media_type="3d",
            task_type=self.task_type,
            wait_checkpoint=context.raise_if_cancelled if context is not None else None,
            poll_interval=_CANCELLATION_POLL_SECONDS,
        ) as handle:
            manifest: ModelManifest = handle.manifest
            runtime: Any = handle.runtime
        if not isinstance(runtime, dict) or "endpoint_base_url" not in runtime:
            raise ValueError(f"3D model {manifest.public_model_id!r} is not a local tool.")

        params = {**manifest.default_params, **request.params}
        # Studio bookkeeping stays here; the tool only gets its own settings.
        tool_params = {
            key: value
            for key, value in params.items()
            if key
            not in {
                "input_asset_id",
                "source_asset_id",
                "source_job_id",
                "reference_asset_path",
                "reuse_action",
                "timeout_seconds",
                "variation",
            }
        }
        output_id = uuid4().hex
        glb_path = self.output_dir / f"{output_id}.glb"
        client = LocalToolClient(
            runtime["endpoint_base_url"], timeout_seconds=runtime["timeout_seconds"]
        )
        try:
            client.run(
                self.task_type,
                source_path,
                glb_path,
                prompt=request.prompt,
                seed=request.seed,
                params=tool_params,
                on_progress=(
                    (lambda value: context.report_progress(value * 0.9)) if context else None
                ),
                checkpoint=context.raise_if_cancelled if context is not None else None,
            )
        except BaseException:
            glb_path.unlink(missing_ok=True)
            raise
        return self._finish_result(
            request,
            context,
            output_id=output_id,
            glb_path=glb_path,
            source=source,
            model={
                "model_id": manifest.public_model_id,
                "manifest_id": manifest.id,
                "model_display_name": manifest.display_name,
                "model_runtime": manifest.runtime,
                "model_provider": manifest.provider,
                "loader": manifest.loader,
            },
            params=params,
            provenance={"source": "local_tool", "pipeline": [self.task_type, "preview_render"]},
        )


__all__ = [
    "FINISH_TASK_TYPE",
    "FromAssetGenerator",
    "Model3DFinishGenerator",
    "Model3DToolGenerator",
]
