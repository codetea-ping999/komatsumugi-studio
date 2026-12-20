"""Manifest-backed model listing endpoints."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, ConfigDict, Field

from apps.api.dependencies import get_services
from bootstrap import ApplicationServices
from core.models import ModelManifest, evaluate_manifest_readiness
from core.models.image_pipelines import resolve_image_pipeline_family
from core.schemas.generation import MediaType

router = APIRouter(prefix="/models", tags=["models"])


class ModelSummary(BaseModel):
    """UI-safe model metadata derived from manifests."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1)
    internal_id: str = Field(min_length=1)
    display_name: str = Field(min_length=1)
    media_type: MediaType
    task_type: str = Field(min_length=1)
    provider: str = Field(min_length=1)
    default_params: dict[str, object] = Field(default_factory=dict)
    tags: list[str] = Field(default_factory=list)
    is_default: bool = False
    is_available: bool = False
    runtime_status: str = Field(min_length=1)
    availability_message: str = ""
    supports_negative_prompt: bool = True
    supports_image_edit: bool = False


class ModelsResponse(BaseModel):
    """Wrapper response for manifest-backed model metadata."""

    model_config = ConfigDict(extra="forbid")

    models: list[ModelSummary] = Field(default_factory=list)


def supports_image_edit(manifest: ModelManifest) -> bool:
    """Only advertise the local, actually implemented img2img route."""
    capability = manifest.reference_capability
    return (
        manifest.enabled
        and manifest.media_type == "image"
        and manifest.task_type == "text-to-image"
        and manifest.provider == "local"
        and manifest.runtime == "diffusers"
        and manifest.loader == "diffusers_image_loader"
        and resolve_image_pipeline_family(manifest.pipeline_class).img2img_pipeline_class is not None
        and capability is not None
        and "img2img" in capability.supported_modes
        and bool(capability.supported_roles)
        and "none" in capability.supported_preprocessing
        and capability.max_strength > 0
        and capability.max_references_per_role >= 1
    )


def _serialize_manifest(manifest: ModelManifest) -> ModelSummary:
    readiness = evaluate_manifest_readiness(manifest)
    return ModelSummary(
        id=manifest.public_model_id,
        internal_id=manifest.id,
        display_name=manifest.display_name,
        media_type=manifest.media_type,
        task_type=manifest.task_type,
        provider=manifest.provider,
        default_params=dict(manifest.default_params),
        tags=list(manifest.tags),
        is_default=manifest.is_default,
        is_available=readiness.is_ready,
        runtime_status=readiness.status,
        supports_image_edit=supports_image_edit(manifest),
        availability_message=readiness.message,
        supports_negative_prompt=(
            resolve_image_pipeline_family(manifest.pipeline_class).supports_negative_prompt
            if manifest.media_type == "image"
            else True
        ),
    )


@router.get(
    "",
    response_model=ModelsResponse,
    summary="List enabled public models",
)
def list_models(
    media_type: MediaType | None = Query(default=None),
    services: ApplicationServices = Depends(get_services),
) -> ModelsResponse:
    """Return enabled model metadata from the configured service graph."""

    manifests = services.model_service.list_models(media_type=media_type)

    return ModelsResponse(
        models=[_serialize_manifest(manifest) for manifest in manifests]
    )
