"""Gallery endpoints for browsing and reusing generated outputs."""

from __future__ import annotations

from collections import Counter
from datetime import datetime, timedelta, timezone
import logging
from pathlib import Path
import re
import secrets
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field, StrictBool

from apps.api.dependencies import get_services
from apps.api.routes.gallery_tags import (
    AssetIdStr,
    BulkUpdateGalleryTags,
    TagDeleteRequest,
    TagMergeRequest,
    TagOperationResponse,
    TagRenameRequest,
    UpdateGalleryTags,
    matches_tag,
    normalize_tags,
    tag_group,
    validate_tag_name,
)
from core.auto_tags import (
    AutoTagRule,
    load_auto_tag_rules,
    plan_auto_tags,
    save_auto_tag_rules,
)
from apps.api.export_paths import resolve_export_dir, sanitize_export_name
from bootstrap import ApplicationServices
from core.assets import Asset
from core.audio_conditioning import inspect_wav_reference
from core.jobs import JobRecord
from core.quality import calibrate_quality_report
from core.models.gnm_body import GNM_MODEL_IDS, IDENTITY_SHA256, POSES, WEIGHT_SHA256
from core.reference_capabilities import MissingReferenceAssetError, UnsupportedReferenceError
from core.schemas import GenerationRequest
from core.storage.repositories.job_repository import JobRecordDecodeError

router = APIRouter(prefix="/gallery", tags=["gallery"])
logger = logging.getLogger(__name__)


class GalleryItemResponse(BaseModel):
    """Gallery item summary used by the web UI and export flows."""

    model_config = ConfigDict(extra="forbid")

    asset_id: str = Field(min_length=1)
    job_id: str = Field(min_length=1)
    project_id: str | None = None
    project_name: str | None = None
    media_type: str = Field(min_length=1)
    prompt: str
    model_id: str = Field(min_length=1)
    output_path: str = Field(min_length=1)
    preview_path: str | None = None
    created_at: datetime
    updated_at: datetime
    quality_score: float | None = None
    quality_level: str | None = None
    semantic_alignment_score: float | None = None
    creative_alignment_score: float | None = None
    quality_score_calibrated: float | None = None
    semantic_alignment_score_calibrated: float | None = None
    creative_alignment_score_calibrated: float | None = None
    feedback_count: int = 0
    average_feedback_quality: float | None = None
    reuse_count: int = 0
    export_count: int = 0
    variation_index: int | None = None
    seed: int | None = None
    success: bool = True
    batch_id: str | None = None
    batch_label: str | None = None
    tags: list[str] = Field(default_factory=list)
    favorite: bool = False


class GalleryAssetDetailResponse(GalleryItemResponse):
    """Detailed gallery asset payload with metadata and feedback."""

    seed_decimal: str | None = None
    can_replay_without_seed: bool = False

    quality_report: dict[str, Any] = Field(default_factory=dict)
    request_snapshot: dict[str, Any] = Field(default_factory=dict)
    metadata: dict[str, Any] = Field(default_factory=dict)
    feedback_summary: dict[str, Any] = Field(default_factory=dict)
    export_paths: list[str] = Field(default_factory=list)
    parent_asset_id: str | None = None
    lineage: list[str] = Field(default_factory=list)


class GalleryStatsResponse(BaseModel):
    """Gallery statistics."""

    model_config = ConfigDict(extra="forbid")

    total_items: int = Field(ge=0)
    total_by_media_type: dict[str, int] = Field(default_factory=dict)
    total_by_project: dict[str, int] = Field(default_factory=dict)
    average_quality_score: float | None = None
    total_reuse_count: int = Field(ge=0)
    total_export_count: int = Field(ge=0)


class ReuseAssetRequest(BaseModel):
    """Reuse an existing asset as the basis for a new generation request."""

    model_config = ConfigDict(extra="forbid")

    action: Literal["variation", "rerun", "melody"] = "rerun"
    seed_mode: Literal["same"] | None = None
    prompt: str | None = None
    negative_prompt: str | None = None
    model_id: str | None = None
    seed: int | None = None
    output_format: str | None = None
    project_id: str | None = None
    params: dict[str, Any] = Field(default_factory=dict)


class ReuseAssetResponse(BaseModel):
    """Response returned when a reused asset spawns a new job."""

    model_config = ConfigDict(extra="forbid")

    asset_id: str = Field(min_length=1)
    job_id: str = Field(min_length=1)
    status: str = Field(min_length=1)
    project_id: str | None = None


class ExportAssetRequest(BaseModel):
    """Request shape for exporting a gallery asset to a reusable location."""

    model_config = ConfigDict(extra="forbid")

    destination_dir: str | None = None
    destination_name: str | None = None
    include_metadata: bool = True


class ExportAssetResponse(BaseModel):
    """Export result details."""

    model_config = ConfigDict(extra="forbid")

    asset_id: str = Field(min_length=1)
    export_path: str = Field(min_length=1)
    metadata_path: str | None = None


class BindAssetProjectRequest(BaseModel):
    """Bind an asset and its source job to a project."""

    model_config = ConfigDict(extra="forbid")

    project_id: str | None = None


class SetFavoriteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    favorite: StrictBool


class AutoTagRulesPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    rules: list[AutoTagRule] = Field(default_factory=list, max_length=100)


class AutoTagApplyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    dry_run: bool = False
    asset_ids: list[AssetIdStr] | None = Field(default=None, min_length=1, max_length=200)
    media_type: str | None = None
    project_id: str | None = None


class AutoTagApplyResponse(BaseModel):
    dry_run: bool
    matched_count: int = Field(ge=0)
    updated_count: int = Field(ge=0)
    matched_asset_ids: list[str] = Field(default_factory=list)
    added_tag_counts: dict[str, int] = Field(default_factory=dict)


def _validate_tag_or_422(tag: str) -> str:
    try:
        return validate_tag_name(tag)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


def _validate_tags_or_422(tags: list[str]) -> list[str]:
    return [_validate_tag_or_422(tag) for tag in normalize_tags(tags)]


def _apply_tag_changes(
    services: ApplicationServices,
    desired: dict[str, list[str]],
) -> list[str]:
    """Apply already-validated tag lists and return the changed asset ids."""

    changed = [
        asset_id
        for asset_id, tags in desired.items()
        if (asset := services.asset_repository.get(asset_id)) is not None
        and asset.tags != tags
    ]
    if changed:
        services.asset_repository.apply_tag_edits(
            {asset_id: (desired[asset_id], None) for asset_id in changed}
        )
    return changed


def _tag_operation_response(
    operation: str,
    *,
    affected: list[str],
    dry_run: bool,
) -> TagOperationResponse:
    return TagOperationResponse(
        operation=operation,  # type: ignore[arg-type]
        dry_run=dry_run,
        affected_count=len(affected),
        updated_count=0 if dry_run else len(affected),
        affected_asset_ids=affected,
    )


def _build_job_to_batch_map(services: ApplicationServices) -> dict[str, tuple[str, str]]:
    """Map every job id currently owned by a batch to ``(batch_id, item_label)``.

    Built once per gallery list request rather than once per asset, since a
    per-asset ``find_by_job_id`` scan would be quadratic in the number of batches.
    """

    job_to_batch: dict[str, tuple[str, str]] = {}
    for record in services.batch_repository.list_all():
        for item in record.items:
            if item.job_id is not None:
                job_to_batch[item.job_id] = (record.id, item.label)
    return job_to_batch


def _resolve_batch_info(
    asset: Asset,
    services: ApplicationServices,
    *,
    batch_lookup: dict[str, tuple[str, str]] | None,
) -> tuple[str | None, str | None]:
    if batch_lookup is not None:
        found = batch_lookup.get(asset.job_id)
        return found if found is not None else (None, None)
    record = services.batch_repository.find_by_job_id(asset.job_id)
    if record is None:
        return None, None
    item = next((entry for entry in record.items if entry.job_id == asset.job_id), None)
    return record.id, (item.label if item is not None else None)


def _readable_source_job(
    asset: Asset,
    services: ApplicationServices,
) -> JobRecord | None:
    """Return the asset's source job, or None when its row cannot be decoded.

    The asset has its own file and request snapshot, so a broken job row must
    not hide it or fail the whole gallery.
    """

    try:
        source_job = services.job_repository.get(asset.job_id)
    except JobRecordDecodeError:
        logger.warning("Using asset %s without its unreadable job %s", asset.id, asset.job_id)
        return None
    if source_job is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Source job not found")
    return source_job


def _serialize_gallery_item(
    asset: Asset,
    services: ApplicationServices,
    *,
    batch_lookup: dict[str, tuple[str, str]] | None = None,
) -> GalleryItemResponse:
    source_job = _readable_source_job(asset, services)

    feedback_summary = services.feedback_repository.summarize(asset_id=asset.id)
    quality_report = _extract_quality_report(asset, feedback_summary)
    project = services.project_repository.get(asset.project_id) if asset.project_id else None
    batch_id, batch_label = _resolve_batch_info(asset, services, batch_lookup=batch_lookup)

    return GalleryItemResponse(
        asset_id=asset.id,
        job_id=asset.job_id,
        project_id=asset.project_id,
        project_name=project.name if project is not None else None,
        media_type=asset.media_type,
        prompt=asset.prompt,
        model_id=(
            asset.model_id
            or (source_job.request.model_id if source_job is not None else None)
            or "default"
        ),
        output_path=asset.path,
        preview_path=asset.preview_path,
        created_at=asset.created_at,
        updated_at=asset.updated_at,
        quality_score=_number_or_none(quality_report.get("quality_score")),
        quality_level=_string_or_none(quality_report.get("quality_level")),
        semantic_alignment_score=_number_or_none(quality_report.get("semantic_alignment_score")),
        creative_alignment_score=_number_or_none(quality_report.get("creative_alignment_score")),
        quality_score_calibrated=_number_or_none(quality_report.get("quality_score_calibrated")),
        semantic_alignment_score_calibrated=_number_or_none(
            quality_report.get("semantic_alignment_score_calibrated")
        ),
        creative_alignment_score_calibrated=_number_or_none(
            quality_report.get("creative_alignment_score_calibrated")
        ),
        feedback_count=int(feedback_summary.get("total_feedback", 0)),
        average_feedback_quality=_number_or_none(feedback_summary.get("average_quality_rating")),
        reuse_count=int(asset.metadata.get("reuse_count", 0)),
        export_count=len(asset.export_paths),
        variation_index=_integer_or_none(asset.metadata.get("variation_index")),
        seed=_integer_or_none(asset.metadata.get("seed")),
        success=Path(asset.path).exists(),
        batch_id=batch_id,
        batch_label=batch_label,
        tags=asset.tags,
        favorite=asset.favorite,
    )


def _serialize_gallery_detail(
    asset: Asset,
    services: ApplicationServices,
) -> GalleryAssetDetailResponse:
    source_job = _readable_source_job(asset, services)

    feedback_summary = services.feedback_repository.summarize(asset_id=asset.id)
    quality_report = _extract_quality_report(asset, feedback_summary)
    summary = _serialize_gallery_item(asset, services)
    request_snapshot = _request_from_asset(asset, source_job)
    exact_seed = request_snapshot.seed
    return GalleryAssetDetailResponse(
        seed_decimal=str(exact_seed) if exact_seed is not None else None,
        can_replay_without_seed=_gnm_fixed_preview_replay(asset, request_snapshot),
        **summary.model_dump(),
        quality_report=quality_report,
        request_snapshot=request_snapshot.model_dump(mode="json"),
        metadata=dict(asset.metadata),
        feedback_summary=feedback_summary,
        export_paths=list(asset.export_paths),
        parent_asset_id=asset.parent_asset_id,
        lineage=list(asset.lineage),
    )


def _extract_quality_report(
    asset: Asset,
    feedback_summary: dict[str, Any],
) -> dict[str, Any]:
    quality_report = asset.metadata.get("quality_report")
    if not isinstance(quality_report, dict):
        quality_report = {}
    return calibrate_quality_report(dict(quality_report), feedback_summary)


def _rebind_source_job_project(
    services: ApplicationServices,
    *,
    job_id: str,
    project_id: str | None,
) -> None:
    source_job = services.job_repository.get(job_id)
    if source_job is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Source job not found")

    current_project_id = source_job.project_id
    # Add before removing: an unknown target must leave the job where it was.
    if project_id and project_id != current_project_id:
        if services.project_repository.add_job(project_id, job_id) is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")
    if current_project_id and current_project_id != project_id:
        services.project_repository.remove_job(current_project_id, job_id)
    services.job_repository.update_project(job_id, project_id)
    services.asset_repository.bind_job_assets(job_id, project_id)


def _gnm_fixed_preview_replay(asset: Asset, request: GenerationRequest) -> bool:
    """Only a persisted, matching fixed-identity preview can bypass a saved seed."""
    provenance = asset.metadata.get("provenance")
    if request.media_type != "3d" or request.model_id != "gnm-body-preview":
        return False
    if asset.media_type != "3d" or asset.model_id != "gnm-body-preview":
        return False
    pose = request.params.get("pose", "neutral")
    return (
        isinstance(pose, str)
        and pose in POSES
        and isinstance(provenance, dict)
        and provenance.get("source") == "gnm_body_preview"
        and provenance.get("seed_applied") is False
        and provenance.get("identity_sha256") == IDENTITY_SHA256
        and provenance.get("checkpoint_sha256") == WEIGHT_SHA256
        and provenance.get("pose") == pose
    )


def _build_reuse_request(
    source_asset: Asset,
    services: ApplicationServices,
    req: ReuseAssetRequest,
) -> tuple[GenerationRequest, str | None]:
    source_job = _readable_source_job(source_asset, services)

    project_id = req.project_id if req.project_id is not None else source_asset.project_id
    if project_id is not None and services.project_repository.get(project_id) is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")

    source_request = _request_from_asset(source_asset, source_job)
    selected_model_id = (
        req.model_id if req.model_id is not None else source_request.model_id
    )
    if req.action == "melody":
        _validate_melody_reuse(
            source_asset,
            services,
            model_id=selected_model_id,
        )

    if req.seed_mode == "same":
        if req.action != "rerun" or req.seed is not None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="seed_mode=same requires rerun without an explicit seed.",
            )
        fixed_identity = _gnm_fixed_preview_replay(source_asset, source_request)
        if fixed_identity and (
            selected_model_id != source_request.model_id
            or req.params
            or req.prompt is not None
            or req.negative_prompt is not None
            or req.output_format is not None
        ):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Fixed identity replay must keep the saved model and settings.",
            )
        if source_request.seed is None and not fixed_identity:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail={
                    "code": "source_seed_unavailable",
                    "message": "No saved seed is available for this asset.",
                },
            )
        seed = None if fixed_identity else source_request.seed
    elif req.seed is not None:
        seed = req.seed
    elif req.action == "rerun":
        seed = (
            None if selected_model_id == "gnm-body-preview"
            and _gnm_fixed_preview_replay(source_asset, source_request)
            else secrets.randbits(63)
        )
    else:
        seed = source_request.seed

    next_params = {
        **dict(source_request.params),
        **dict(req.params),
        "source_asset_id": source_asset.id,
        "source_job_id": source_asset.job_id,
        "reference_asset_path": source_asset.path,
        "reuse_action": req.action,
    }
    generation_request = source_request.model_copy(
        update={
            # A blank prompt can never generate anything, so it means "keep the
            # source prompt" rather than a request that is doomed to fail.
            "prompt": (
                req.prompt
                if req.prompt is not None and req.prompt.strip()
                else source_request.prompt
            ),
            "negative_prompt": (
                req.negative_prompt
                if req.negative_prompt is not None
                else source_request.negative_prompt
            ),
            "model_id": selected_model_id,
            "seed": seed,
            "output_format": (
                req.output_format
                if req.output_format is not None
                else source_request.output_format
            ),
            "params": next_params,
        }
    )
    return generation_request, project_id


def _request_from_asset(
    source_asset: Asset,
    source_job: JobRecord | None,
) -> GenerationRequest:
    snapshot = source_asset.metadata.get("request_snapshot")
    if isinstance(snapshot, dict):
        try:
            return GenerationRequest.model_validate(snapshot)
        except (TypeError, ValueError):
            pass
    if source_job is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="The settings saved for this asset cannot be read.",
        )
    return source_job.request


def _validate_melody_reuse(
    source_asset: Asset,
    services: ApplicationServices,
    *,
    model_id: str | None,
) -> None:
    """Reject invalid melody requests before a queued job or reuse mark exists."""

    if source_asset.media_type != "audio":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Melody conditioning requires an audio Gallery asset.",
        )
    try:
        manifest = services.model_service.get_manifest(
            model_id,
            media_type="audio",
            task_type="text-to-music",
        )
    except LookupError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc
    if "melody-conditioning" not in manifest.tags:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"Model {manifest.public_model_id!r} does not support melody conditioning."
            ),
        )

    reference_minimum = manifest.default_params.get("min_reference_duration_seconds")
    reference_limit = manifest.default_params.get("max_reference_duration_seconds")
    try:
        min_reference_duration_seconds = float(reference_minimum)
        max_reference_duration_seconds = float(reference_limit)
    except (TypeError, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Melody model does not define a valid reference duration limit.",
        ) from exc
    try:
        inspect_wav_reference(
            source_asset.path,
            min_duration_seconds=min_reference_duration_seconds,
            max_duration_seconds=max_reference_duration_seconds,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc


@router.get("", response_model=list[GalleryItemResponse])
def list_gallery(
    media_type: str | None = Query(None, min_length=1),
    project_id: str | None = Query(None, min_length=1),
    q: str | None = Query(None, min_length=1),
    batch_id: str | None = Query(None, min_length=1),
    limit: int = Query(50, ge=1, le=200),
    services: ApplicationServices = Depends(get_services),
) -> list[GalleryItemResponse]:
    batch_lookup = _build_job_to_batch_map(services)

    items = _matching_assets(services, batch_lookup, media_type, project_id, q, batch_id)
    return [
        _serialize_gallery_item(item, services, batch_lookup=batch_lookup) for item in items[:limit]
    ]


def _rating_sort_value(asset: Asset) -> float:
    report = asset.metadata.get("quality_report")
    if isinstance(report, dict):
        score = report.get("quality_score")
        if isinstance(score, (int, float)):
            return float(score)
    return -1.0


def _sort_gallery_items(items: list[Asset], order: str) -> list[Asset]:
    if order == "oldest":
        return sorted(items, key=lambda item: (item.created_at, item.id))
    if order == "updated":
        return sorted(items, key=lambda item: (item.updated_at, item.created_at), reverse=True)
    if order == "rating":
        return sorted(
            items,
            key=lambda item: (_rating_sort_value(item), item.created_at, item.id),
            reverse=True,
        )
    if order == "reuse":
        return sorted(
            items,
            key=lambda item: (
                int(item.metadata.get("reuse_count", 0)),
                item.created_at,
                item.id,
            ),
            reverse=True,
        )
    if order == "export":
        return sorted(
            items,
            key=lambda item: (len(item.export_paths), item.created_at, item.id),
            reverse=True,
        )
    return sorted(
        items,
        key=lambda item: (item.created_at, item.id),
        reverse=True,
    )


def _matching_assets(
    services: ApplicationServices,
    batch_lookup: dict[str, tuple[str, str]],
    media_type: str | None,
    project_id: str | None,
    q: str | None,
    batch_id: str | None,
) -> list[Asset]:
    items = services.asset_repository.list_all(
        media_type=media_type, project_id=project_id, query_text=q,
    )
    if batch_id is None:
        return items
    return [item for item in items if batch_lookup.get(item.job_id, (None, None))[0] == batch_id]


class GalleryPage(BaseModel):
    items: list[GalleryItemResponse]
    total: int
    tag_counts: dict[str, int]
    untagged_count: int
    favorite_count: int
    related_counts: dict[str, int]
    cover_path: str | None


SearchTarget = Literal["all", "tag", "exact", "prompt", "model"]


def _keyword_matches(item: Asset, target: SearchTarget, keyword: str) -> bool:
    if target == "prompt":
        return keyword in item.prompt.casefold()
    if target == "model":
        return keyword in (item.model_id or "").casefold()
    return matches_tag(item.tags, keyword, exact=target == "exact")


@router.get("/browse", response_model=GalleryPage)
def browse_gallery(
    media_type: str | None = None,
    project_id: str | None = None,
    q: str | None = None,
    batch_id: str | None = None,
    tag: list[str] = Query(default=[]),
    untagged: bool = False,
    favorite: bool = False,
    target: SearchTarget = "all",
    days: int = Query(0, ge=0, le=3650),
    order: Literal[
        "newest", "oldest", "updated", "rating", "reuse", "export"
    ] = "newest",
    offset: int = Query(0, ge=0),
    limit: int = Query(24, ge=1, le=100),
    services: ApplicationServices = Depends(get_services),
) -> GalleryPage:
    lookup = _build_job_to_batch_map(services)
    items = _matching_assets(
        services, lookup, media_type, project_id,
        q if target == "all" else None, batch_id,
    )
    if target != "all" and q:
        keyword = q.strip().casefold()
        items = [item for item in items if _keyword_matches(item, target, keyword)]
    if days:
        cutoff = datetime.now(timezone.utc) - timedelta(days=days)
        items = [item for item in items if item.created_at >= cutoff]
    items = _sort_gallery_items(items, order)
    counts = Counter(name for item in items for name in dict.fromkeys(item.tags))
    untagged_count = sum(not item.tags for item in items)
    favorite_count = sum(item.favorite for item in items)
    required = set(tag)
    matches = [
        item for item in items
        if (not untagged or not item.tags)
        and (not favorite or item.favorite)
        and required.issubset(item.tags)
    ]
    related = Counter(
        name for item in matches for name in dict.fromkeys(item.tags) if name not in required
    ) if required else Counter()
    return GalleryPage(
        related_counts=dict(related.most_common(16)),
        cover_path=matches[0].preview_path if required and matches else None,
        items=[
            _serialize_gallery_item(item, services, batch_lookup=lookup)
            for item in matches[offset : offset + limit]
        ],
        total=len(matches),
        tag_counts=dict(counts.most_common()),
        untagged_count=untagged_count,
        favorite_count=favorite_count,
    )


@router.patch("/tags/bulk", response_model=TagOperationResponse)
def bulk_update_gallery_tags(
    req: BulkUpdateGalleryTags,
    services: ApplicationServices = Depends(get_services),
) -> TagOperationResponse:
    asset_ids = list(dict.fromkeys(req.asset_ids))
    assets: list[Asset] = []
    missing: list[str] = []
    for asset_id in asset_ids:
        asset = services.asset_repository.get(asset_id)
        if asset is None:
            missing.append(asset_id)
        else:
            assets.append(asset)
    if missing:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Gallery asset not found: {', '.join(missing[:5])}",
        )
    add = _validate_tags_or_422(req.add)
    remove = normalize_tags(req.remove)
    desired: dict[str, list[str]] = {}
    for asset in assets:
        if req.mode == "clear":
            next_tags: list[str] = []
        elif req.mode == "replace":
            next_tags = list(add)
        else:
            next_tags = [tag for tag in asset.tags if tag not in remove]
            for tag in add:
                if tag not in next_tags:
                    next_tags.append(tag)
        if len(next_tags) > 32:
            raise HTTPException(
                status_code=422,
                detail=f"Tag limit (32) exceeded for {asset.id}",
            )
        desired[asset.id] = next_tags
    changed = _apply_tag_changes(services, desired)
    return TagOperationResponse(
        operation="bulk",
        affected_count=len(changed),
        updated_count=len(changed),
        affected_asset_ids=changed,
    )


@router.post("/tags/rename", response_model=TagOperationResponse)
def rename_gallery_tag(
    req: TagRenameRequest,
    services: ApplicationServices = Depends(get_services),
) -> TagOperationResponse:
    old_tag = _validate_tag_or_422(req.old_tag)
    new_tag = _validate_tag_or_422(req.new_tag)
    if tag_group(old_tag) != tag_group(new_tag):
        raise HTTPException(
            status_code=422,
            detail="Renaming across character:/category:/free groups is not allowed",
        )
    desired: dict[str, list[str]] = {}
    for asset in services.asset_repository.list_all():
        if old_tag not in asset.tags:
            continue
        next_tags: list[str] = []
        for tag in asset.tags:
            replacement = new_tag if tag == old_tag else tag
            if replacement not in next_tags:
                next_tags.append(replacement)
        if asset.tags != next_tags:
            desired[asset.id] = next_tags
    if req.dry_run:
        return _tag_operation_response("rename", affected=list(desired), dry_run=True)
    changed = _apply_tag_changes(services, desired)
    return _tag_operation_response("rename", affected=changed, dry_run=False)


@router.post("/tags/merge", response_model=TagOperationResponse)
def merge_gallery_tags(
    req: TagMergeRequest,
    services: ApplicationServices = Depends(get_services),
) -> TagOperationResponse:
    target = _validate_tag_or_422(req.target_tag)
    sources = _validate_tags_or_422(req.source_tags)
    if any(tag_group(source) != tag_group(target) for source in sources):
        raise HTTPException(
            status_code=422,
            detail="Merging across character:/category:/free groups is not allowed",
        )
    source_set = set(sources)
    desired: dict[str, list[str]] = {}
    for asset in services.asset_repository.list_all():
        if not any(tag in source_set for tag in asset.tags):
            continue
        next_tags = [tag for tag in asset.tags if tag not in source_set]
        if target not in next_tags:
            insert_at = len(next_tags)
            for index, tag in enumerate(asset.tags):
                if tag in source_set and tag != target:
                    insert_at = sum(
                        1 for earlier in asset.tags[:index] if earlier not in source_set
                    )
                    break
            next_tags.insert(insert_at, target)
        deduped = list(dict.fromkeys(next_tags))
        if len(deduped) > 32:
            raise HTTPException(
                status_code=422,
                detail=f"Tag limit (32) exceeded for {asset.id}",
            )
        desired[asset.id] = deduped
    changed_ids = [
        asset_id
        for asset_id, tags in desired.items()
        if (asset := services.asset_repository.get(asset_id)) is not None
        and asset.tags != tags
    ]
    if req.dry_run:
        return _tag_operation_response("merge", affected=changed_ids, dry_run=True)
    changed = _apply_tag_changes(services, desired)
    return _tag_operation_response("merge", affected=changed, dry_run=False)


@router.post("/tags/delete", response_model=TagOperationResponse)
def delete_gallery_tags(
    req: TagDeleteRequest,
    services: ApplicationServices = Depends(get_services),
) -> TagOperationResponse:
    tags = _validate_tags_or_422(req.tags)
    target = set(tags)
    desired: dict[str, list[str]] = {}
    for asset in services.asset_repository.list_all():
        if any(tag in target for tag in asset.tags):
            desired[asset.id] = [tag for tag in asset.tags if tag not in target]
    changed_ids = [
        asset_id
        for asset_id, next_tags in desired.items()
        if (asset := services.asset_repository.get(asset_id)) is not None
        and asset.tags != next_tags
    ]
    if req.dry_run:
        return _tag_operation_response("delete", affected=changed_ids, dry_run=True)
    changed = _apply_tag_changes(services, desired)
    return _tag_operation_response("delete", affected=changed, dry_run=False)


@router.get("/auto-tags/rules", response_model=AutoTagRulesPayload)
def get_auto_tag_rules(
    services: ApplicationServices = Depends(get_services),
) -> AutoTagRulesPayload:
    return AutoTagRulesPayload(
        rules=load_auto_tag_rules(services.asset_repository.auto_tag_rules_path)
    )


@router.put("/auto-tags/rules", response_model=AutoTagRulesPayload)
def put_auto_tag_rules(
    req: AutoTagRulesPayload,
    services: ApplicationServices = Depends(get_services),
) -> AutoTagRulesPayload:
    ids = [rule.id for rule in req.rules]
    if len(ids) != len(set(ids)):
        raise HTTPException(status_code=422, detail="Auto-tag rule ids must be unique")
    save_auto_tag_rules(services.asset_repository.auto_tag_rules_path, req.rules)
    return req


@router.post("/auto-tags/apply", response_model=AutoTagApplyResponse)
def apply_auto_tag_rules(
    req: AutoTagApplyRequest,
    services: ApplicationServices = Depends(get_services),
) -> AutoTagApplyResponse:
    if req.asset_ids is not None:
        asset_ids = list(dict.fromkeys(req.asset_ids))
        assets: list[Asset] = []
        missing: list[str] = []
        for asset_id in asset_ids:
            asset = services.asset_repository.get(asset_id)
            if asset is None:
                missing.append(asset_id)
            else:
                assets.append(asset)
        if missing:
            raise HTTPException(
                status_code=404,
                detail=f"Gallery asset not found: {', '.join(missing[:5])}",
            )
    else:
        assets = services.asset_repository.list_all(
            media_type=req.media_type, project_id=req.project_id
        )
    rules = load_auto_tag_rules(services.asset_repository.auto_tag_rules_path)
    matched_ids: list[str] = []
    added_counts: Counter[str] = Counter()
    updates: dict[str, tuple[list[str], dict[str, Any] | None]] = {}
    for asset in assets:
        new_tags, new_metadata, added = plan_auto_tags(asset, rules)
        if not added:
            continue
        matched_ids.append(asset.id)
        added_counts.update(added)
        if not req.dry_run:
            updates[asset.id] = (
                new_tags,
                new_metadata if new_metadata != asset.metadata else None,
            )
    updated_count = 0
    if not req.dry_run and updates:
        updated_count = len(services.asset_repository.apply_tag_edits(updates))
    return AutoTagApplyResponse(
        dry_run=req.dry_run,
        matched_count=len(matched_ids),
        updated_count=updated_count,
        matched_asset_ids=matched_ids,
        added_tag_counts=dict(added_counts),
    )


@router.patch("/{asset_id}/tags", response_model=GalleryItemResponse)
def update_gallery_tags(
    asset_id: str,
    req: UpdateGalleryTags,
    services: ApplicationServices = Depends(get_services),
) -> GalleryItemResponse:
    asset = services.asset_repository.get(asset_id)
    if asset is None:
        raise HTTPException(status_code=404, detail="Gallery asset not found")
    tags = normalize_tags(req.tags)
    saved = services.asset_repository.apply_tag_edits({asset_id: (tags, None)})
    updated = saved[0] if saved else asset
    # Keep the gallery's generation order stable while organizing older works.
    return _serialize_gallery_item(updated, services)


@router.put("/{asset_id}/favorite", response_model=GalleryItemResponse)
def set_gallery_favorite(
    asset_id: str,
    req: SetFavoriteRequest,
    services: ApplicationServices = Depends(get_services),
) -> GalleryItemResponse:
    asset = services.asset_repository.set_favorite(asset_id, req.favorite)
    if asset is None:
        raise HTTPException(status_code=404, detail="Gallery asset not found")
    return _serialize_gallery_item(asset, services)


@router.get("/job/{job_id}", response_model=GalleryAssetDetailResponse)
def get_gallery_item_by_job(
    job_id: str,
    services: ApplicationServices = Depends(get_services),
) -> GalleryAssetDetailResponse:
    asset = services.asset_repository.get_primary_by_job(job_id)
    if asset is None:
        source_job = services.job_repository.get(job_id)
        if source_job is not None and source_job.status == "succeeded":
            # A job status and its JSON asset record live in different stores.
            # Reconcile only this requested job if the status became visible
            # just before JobService finished writing the gallery record.
            services.asset_repository.sync_job(source_job)
            asset = services.asset_repository.get_primary_by_job(job_id)
    if asset is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Gallery asset not found")
    return _serialize_gallery_detail(asset, services)


@router.get("/stats", response_model=GalleryStatsResponse)
def get_gallery_stats(
    services: ApplicationServices = Depends(get_services),
) -> GalleryStatsResponse:
    items = services.asset_repository.list_all()

    total_by_media_type: dict[str, int] = {}
    total_by_project: dict[str, int] = {}
    quality_scores: list[float] = []
    total_reuse_count = 0
    total_export_count = 0

    for asset in items:
        total_by_media_type[asset.media_type] = total_by_media_type.get(asset.media_type, 0) + 1
        project_key = asset.project_id or "unassigned"
        total_by_project[project_key] = total_by_project.get(project_key, 0) + 1
        quality_report = asset.metadata.get("quality_report")
        if isinstance(quality_report, dict):
            score = quality_report.get("quality_score")
            if isinstance(score, (int, float)):
                quality_scores.append(float(score))
        total_reuse_count += int(asset.metadata.get("reuse_count", 0))
        total_export_count += len(asset.export_paths)

    average_quality = (
        round(sum(quality_scores) / len(quality_scores), 1) if quality_scores else None
    )
    return GalleryStatsResponse(
        total_items=len(items),
        total_by_media_type=total_by_media_type,
        total_by_project=total_by_project,
        average_quality_score=average_quality,
        total_reuse_count=total_reuse_count,
        total_export_count=total_export_count,
    )


@router.get("/{asset_id}", response_model=GalleryAssetDetailResponse)
def get_gallery_asset(
    asset_id: str,
    services: ApplicationServices = Depends(get_services),
) -> GalleryAssetDetailResponse:
    asset = services.asset_repository.get(asset_id)
    if asset is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Gallery asset not found")
    return _serialize_gallery_detail(asset, services)


@router.post(
    "/{asset_id}/reuse",
    response_model=ReuseAssetResponse,
    status_code=status.HTTP_201_CREATED,
)
def reuse_gallery_asset(
    asset_id: str,
    req: ReuseAssetRequest,
    services: ApplicationServices = Depends(get_services),
) -> ReuseAssetResponse:
    source_asset = services.asset_repository.get(asset_id)
    if source_asset is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Gallery asset not found")

    generation_request, project_id = _build_reuse_request(source_asset, services, req)
    # Fixed-preview reuse can outlive the opt-in bundle or move to another OS.
    # Reject invalid settings before creating a job or recording reuse history.
    if (
        generation_request.media_type == "3d"
        and generation_request.model_id.strip() in GNM_MODEL_IDS
    ):
        try:
            services.generator_registry.get("3d", "text-to-3d").validate_request(
                generation_request
            )
        except (LookupError, ValueError) as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
            ) from exc
    try:
        job = services.job_service.create_job(generation_request, project_id=project_id)
    except (UnsupportedReferenceError, MissingReferenceAssetError) as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
        ) from exc
    if project_id is not None:
        services.project_repository.add_job(project_id, job.id)
    services.asset_repository.mark_reused(
        asset_id,
        action=req.action,
        derived_job_id=job.id,
    )
    return ReuseAssetResponse(
        asset_id=asset_id,
        job_id=job.id,
        status=job.status,
        project_id=project_id,
    )


def _readable_file_name(asset: Asset) -> str:
    """Name a copy after what it shows and when, so a folder of them is legible."""

    words = re.sub(r"[^\w\-]+", "-", asset.prompt, flags=re.UNICODE).strip("-_")[:40].strip("-_")
    suffix = Path(asset.path).suffix
    stem = "_".join(part for part in (words, f"{asset.created_at.astimezone():%Y-%m-%d}", Path(asset.path).stem[-8:]) if part)
    return f"{stem}{suffix}"


def _require_asset_file(asset: Asset) -> None:
    if not Path(asset.path).is_file():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Asset file is missing from the output folder.",
        )


@router.get("/{asset_id}/download", response_class=FileResponse)
def download_gallery_asset(
    asset_id: str,
    services: ApplicationServices = Depends(get_services),
) -> FileResponse:
    asset = services.asset_repository.get(asset_id)
    if asset is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Gallery asset not found")
    _require_asset_file(asset)
    return FileResponse(asset.path, filename=_readable_file_name(asset))


@router.post("/{asset_id}/export", response_model=ExportAssetResponse)
def export_gallery_asset(
    asset_id: str,
    req: ExportAssetRequest,
    services: ApplicationServices = Depends(get_services),
) -> ExportAssetResponse:
    asset = services.asset_repository.get(asset_id)
    if asset is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Gallery asset not found")

    _require_asset_file(asset)
    destination_dir = resolve_export_dir(
        services,
        req.destination_dir,
        default_subpath=asset.media_type,
    )
    destination_name = sanitize_export_name(req.destination_name) or _readable_file_name(asset)
    exported = services.asset_repository.export_asset(
        asset_id,
        export_root=destination_dir,
        destination_name=destination_name,
        include_metadata=req.include_metadata,
    )
    return ExportAssetResponse(
        asset_id=asset_id,
        export_path=exported["export_path"],
        metadata_path=exported["metadata_path"] or None,
    )


@router.patch("/{asset_id}/project", response_model=GalleryAssetDetailResponse)
def bind_gallery_asset_to_project(
    asset_id: str,
    req: BindAssetProjectRequest,
    services: ApplicationServices = Depends(get_services),
) -> GalleryAssetDetailResponse:
    asset = services.asset_repository.get(asset_id)
    if asset is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Gallery asset not found")

    _rebind_source_job_project(services, job_id=asset.job_id, project_id=req.project_id)
    rebound_asset = services.asset_repository.bind_project(asset_id, req.project_id)
    if rebound_asset is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Gallery asset not found")
    return _serialize_gallery_detail(rebound_asset, services)


def _number_or_none(value: object) -> float | None:
    if isinstance(value, (int, float)):
        return float(value)
    return None


def _integer_or_none(value: object) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value


def _string_or_none(value: object) -> str | None:
    return str(value) if isinstance(value, str) else None


__all__ = [
    "BindAssetProjectRequest",
    "ExportAssetRequest",
    "ExportAssetResponse",
    "GalleryAssetDetailResponse",
    "GalleryItemResponse",
    "GalleryStatsResponse",
    "ReuseAssetRequest",
    "ReuseAssetResponse",
    "router",
]
