"""Manifest-backed model listing endpoints."""

from __future__ import annotations

import os

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field

from apps.api.dependencies import get_services
from bootstrap import ApplicationServices
from core.model_download import login_command, offered_download
from core.model_install import install_destination
from core.model_readiness import (
    STATUS_MISSING_DEPENDENCY,
    evaluate_manifest_availability,
    missing_runtime_setup,
    runtime_setup_command,
    supports_local_install,
)
from core.models import ModelManifest
from core.models.audio_runtimes import list_voicevox_voices
from core.models.image_pipelines import resolve_image_pipeline_family
from core.schemas.generation import MediaType

router = APIRouter(prefix="/models", tags=["models"])


class ModelDownloadInfo(BaseModel):
    """What the Setup screen shows before the user agrees to download a model."""

    model_config = ConfigDict(extra="forbid")

    repo_id: str
    page_url: str
    approx_size_bytes: int
    license_name: str
    license_url: str
    commercial_use: bool
    requires_login: bool
    login_command: str | None = Field(
        default=None,
        description="Command that signs in to the source on this computer, when it needs one.",
    )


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
    install_path: str | None = Field(
        default=None,
        description=(
            "Directory the model files belong in, when the model is served from local files."
        ),
    )
    supports_local_install: bool = Field(
        default=False,
        description=(
            "True when a downloaded folder can be checked and placed with "
            "POST /models/{model_id}/install."
        ),
    )
    supports_negative_prompt: bool = True
    setup_command: str | None = Field(
        default=None,
        description=(
            "Command that installs the optional Python packages this model still needs."
        ),
    )
    download: ModelDownloadInfo | None = Field(
        default=None,
        description=(
            "Present when POST /models/{model_id}/download can fetch the files after the "
            "user accepts the licence."
        ),
    )


class ModelsResponse(BaseModel):
    """Wrapper response for manifest-backed model metadata."""

    model_config = ConfigDict(extra="forbid")

    models: list[ModelSummary] = Field(default_factory=list)


class ModelVoice(BaseModel):
    """One voice a speech engine offers."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, description="Value to send as ``params.voice``.")
    name: str
    style: str = ""


class ModelVoicesResponse(BaseModel):
    """Voices reported by the running engine, and the one used when none is chosen."""

    model_config = ConfigDict(extra="forbid")

    voices: list[ModelVoice] = Field(default_factory=list)
    default_voice: str


def _serialize_manifest(manifest: ModelManifest) -> ModelSummary:
    readiness = evaluate_manifest_availability(manifest)
    setup = missing_runtime_setup(manifest.runtime)
    destination = install_destination(
        manifest.runtime,
        manifest.local_path,
        manifest.default_params,
    )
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
        availability_message=readiness.message,
        install_path=str(destination) if destination is not None else None,
        supports_local_install=(
            destination is not None and supports_local_install(manifest.runtime)
        ),
        supports_negative_prompt=(
            resolve_image_pipeline_family(manifest.pipeline_class).supports_negative_prompt
            if manifest.media_type == "image"
            else True
        ),
        setup_command=(
            runtime_setup_command(manifest.runtime)
            if setup is not None and setup.status == STATUS_MISSING_DEPENDENCY
            else None
        ),
        download=_download_info(manifest),
    )


def _download_info(manifest: ModelManifest) -> ModelDownloadInfo | None:
    spec = offered_download(manifest)
    if spec is None:
        return None
    return ModelDownloadInfo(
        repo_id=spec.repo_id,
        page_url=spec.page_url,
        approx_size_bytes=spec.approx_size_bytes,
        license_name=spec.license_name,
        license_url=spec.license_url,
        commercial_use=spec.commercial_use,
        requires_login=spec.requires_login,
        login_command=login_command() if spec.requires_login else None,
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


@router.get(
    "/{model_id}/voices",
    response_model=ModelVoicesResponse,
    summary="List the voices of a running VOICEVOX engine",
)
def list_model_voices(
    model_id: str,
    services: ApplicationServices = Depends(get_services),
) -> ModelVoicesResponse:
    """Ask the engine which voices are installed; the runtime is not loaded.

    Only VOICEVOX decides its voices at run time. Other speech models declare
    theirs in ``default_params.voices``, which ``GET /models`` already returns.
    """

    try:
        manifest = services.model_service.get_manifest(model_id, "audio")
    except Exception as exc:  # resolver raises its own not-found errors
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    if manifest.runtime != "voicevox_http":
        raise HTTPException(
            status_code=422,
            detail=f"Model {model_id!r} does not list its voices from an engine.",
        )
    base_url = os.getenv("VOICEVOX_BASE_URL", "").strip() or manifest.remote_ref or ""
    try:
        voices = list_voicevox_voices(base_url)
    except ValueError as exc:
        raise HTTPException(
            status_code=422,
            detail="VOICEVOX endpoint configuration is invalid or disallowed.",
        ) from exc
    except RuntimeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc
    return ModelVoicesResponse(
        voices=[
            ModelVoice(id=str(voice_id), name=name, style=style)
            for voice_id, name, style in voices
        ],
        default_voice=str(manifest.default_params.get("speaker_id", 1)),
    )
