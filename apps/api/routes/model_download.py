"""Download a model's pinned files after the user accepts its licence."""

from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, ConfigDict, Field

from apps.api.dependencies import get_services
from apps.api.routes.model_install import require_local_request
from bootstrap import ApplicationServices
from core.model_download import DownloadJob, ModelDownloadManager
from core.model_install import ModelInstallError, ModelInUseError
from core.models import RuntimeBusyError
from core.schemas.generation import MediaType

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/models", tags=["models"])


def get_download_manager(request: Request) -> ModelDownloadManager:
    manager = getattr(request.app.state, "model_downloads", None)
    if manager is None:
        manager = ModelDownloadManager()
        request.app.state.model_downloads = manager
    return manager


class StartDownloadRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    media_type: MediaType
    accept_license: str = Field(
        min_length=1,
        description="The licence name shown to the user; must match the manifest's.",
    )
    replace: bool = Field(
        default=False,
        description="Move files already in the install location aside instead of refusing.",
    )


class DownloadStatusResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    model_id: str
    media_type: str
    display_name: str
    status: str = Field(description="preparing, downloading, placing, done, failed or cancelled.")
    total_bytes: int
    downloaded_bytes: int
    message: str
    error_code: str | None = None
    destination: str | None = None
    is_available: bool = False
    restart_required: bool = False


class DownloadListResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    active: DownloadStatusResponse | None = None
    recent: list[DownloadStatusResponse] = Field(default_factory=list)


def _to_response(job: DownloadJob) -> DownloadStatusResponse:
    return DownloadStatusResponse(
        id=job.id,
        model_id=job.model_id,
        media_type=job.media_type,
        display_name=job.display_name,
        status=job.status,
        total_bytes=job.total_bytes,
        downloaded_bytes=job.downloaded_bytes,
        message=job.message,
        error_code=job.error_code,
        destination=job.destination,
        is_available=job.is_available,
        restart_required=job.restart_required,
    )


def _http_error(exc: ModelInstallError) -> HTTPException:
    return HTTPException(
        status_code=exc.status_code, detail={"code": exc.code, "message": str(exc)}
    )


@router.get(
    "/downloads",
    response_model=DownloadListResponse,
    summary="The running model download and recent ones",
    dependencies=[Depends(require_local_request)],
)
def list_downloads(
    manager: ModelDownloadManager = Depends(get_download_manager),
) -> DownloadListResponse:
    active = manager.active()
    return DownloadListResponse(
        active=_to_response(active) if active else None,
        recent=[_to_response(job) for job in manager.recent()],
    )


@router.get(
    "/downloads/{job_id}",
    response_model=DownloadStatusResponse,
    summary="Progress of one model download",
    dependencies=[Depends(require_local_request)],
)
def get_download(
    job_id: str, manager: ModelDownloadManager = Depends(get_download_manager)
) -> DownloadStatusResponse:
    try:
        return _to_response(manager.get(job_id))
    except ModelInstallError as exc:
        raise _http_error(exc) from exc


@router.post(
    "/downloads/{job_id}/cancel",
    response_model=DownloadStatusResponse,
    summary="Stop a model download and delete what it fetched",
    dependencies=[Depends(require_local_request)],
)
def cancel_download(
    job_id: str, manager: ModelDownloadManager = Depends(get_download_manager)
) -> DownloadStatusResponse:
    try:
        return _to_response(manager.cancel(job_id))
    except ModelInstallError as exc:
        raise _http_error(exc) from exc


@router.post(
    "/{model_id}/download",
    response_model=DownloadStatusResponse,
    status_code=status.HTTP_202_ACCEPTED,
    summary="Download a model's pinned files after accepting its licence, then place them",
    dependencies=[Depends(require_local_request)],
)
def start_download(
    model_id: str,
    payload: StartDownloadRequest,
    services: ApplicationServices = Depends(get_services),
    manager: ModelDownloadManager = Depends(get_download_manager),
) -> DownloadStatusResponse:
    try:
        manifest = services.model_service.get_manifest(model_id, payload.media_type)
    except Exception as exc:  # resolver raises its own not-found errors
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    def refuse_while_in_use() -> None:
        try:
            services.model_service.unload_model(manifest.public_model_id)
        except RuntimeBusyError as exc:
            raise ModelInUseError(
                "This model is loading or generating right now. Wait for it to finish, "
                "then download it again."
            ) from exc

    def unload_after_install() -> bool:
        """True when a job still holds the old runtime, so a restart is needed."""

        try:
            services.model_service.unload_model(manifest.public_model_id)
        except RuntimeBusyError:
            logger.warning("Model %s is busy; restart the API to use the new files", manifest.id)
            return True
        return False

    try:
        job = manager.start(
            manifest,
            accepted_license=payload.accept_license,
            replace=payload.replace,
            before_swap=refuse_while_in_use,
            after_install=unload_after_install,
        )
    except ModelInstallError as exc:
        raise _http_error(exc) from exc
    return _to_response(job)
