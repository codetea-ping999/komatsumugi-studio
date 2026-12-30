"""Moving works between Studio folders and looking for a newer release."""

from __future__ import annotations

from dataclasses import replace
import os
from pathlib import Path
import shlex
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, ConfigDict, Field

from apps.api.dependencies import get_services
from apps.api.routes.model_install import (
    PickFolderResponse,
    open_folder_picker,
    require_local_request,
)
from bootstrap import ApplicationServices
from core.studio.layout import StudioLayout, StudioManageError, studio_layout
from core.studio.tasks import StudioTask, StudioTaskRunner
from core.studio.transfer import import_studio, pack_studio, plan_import
from core.studio.update import is_newer, latest_release
from core.version import get_version

ROOT = Path(__file__).resolve().parents[3]

# Every route here reads or writes the API host's folders, or makes it call GitHub.
router = APIRouter(
    prefix="/studio", tags=["studio"], dependencies=[Depends(require_local_request)]
)


def get_task_runner(request: Request) -> StudioTaskRunner:
    # Created with the app, so two first requests cannot make two runners.
    return request.app.state.studio_tasks


def get_layout(services: ApplicationServices = Depends(get_services)) -> StudioLayout:
    """This Studio's folders, as the running services use them."""

    prefix = str(services.output_dir.parent)
    outputs = Path(os.path.abspath(prefix))
    database = services.job_repository.database_path
    try:
        layout = studio_layout(ROOT, environ=dict(os.environ))
    except StudioManageError as exc:
        raise _http_error(exc) from exc
    return replace(
        layout,
        data_dir=database.parent,
        db_name=database.name,
        outputs_dir=outputs,
        recorded_prefixes=tuple(dict.fromkeys((prefix, str(outputs)))),
        image_folder=services.output_dir.name,
    )


def _http_error(exc: StudioManageError) -> HTTPException:
    return HTTPException(
        status_code=exc.status_code, detail={"code": exc.code, "message": str(exc)}
    )


class StudioInfoResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: str
    folder: str
    is_git_checkout: bool = Field(description="Updated with git, not with the commands below.")
    update_command: str
    uninstall_command: str


class UpdateCheckResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    current: str
    latest: str
    is_newer: bool
    page_url: str


class SourceRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source_path: str = Field(min_length=1, description="Absolute path of the other Studio folder.")


class ImportRequest(SourceRequest):
    include_settings: bool = True
    include_models: bool = False


class PackRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    destination_path: str = Field(
        min_length=1, description="Absolute path of an existing folder outside the Studio."
    )
    include_models: bool = False


class MovableModelResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    model_id: str
    display_name: str
    size_bytes: int


class ImportPlanResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    folder: str
    version: str | None
    works: int
    new_works: int = Field(description="Works this Studio does not have yet.")
    projects: int
    stories: int
    loras: int
    unfinished_jobs: int = Field(description="Waiting or interrupted jobs; they stay behind.")
    unsafe_records: int = Field(
        description="Left out: they point outside the outputs folder or do not fit together."
    )
    missing_files: int = Field(description="Works whose file is already gone in the source.")
    copy_bytes: int
    free_bytes: int
    models: list[MovableModelResponse]
    settings_carried: list[str] = Field(description="Names only; values are never returned.")
    settings_kept: list[str]
    settings_skipped: list[str]


class StudioTaskResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    kind: str = Field(description="import or pack.")
    status: str = Field(description="running, done, failed or cancelled.")
    step: str = Field(description="preparing, files, records or models.")
    done: int
    total: int
    error_code: str | None
    message: str
    result: dict[str, Any]


def _task_response(task: StudioTask) -> StudioTaskResponse:
    return StudioTaskResponse(
        id=task.id,
        kind=task.kind,
        status=task.status,
        step=task.step,
        done=task.done,
        total=task.total,
        error_code=task.error_code,
        message=task.message,
        result=task.result,
    )


def _command(action: str) -> str:
    python = "venv\\Scripts\\python.exe" if os.name == "nt" else "./venv/bin/python"
    folder = f'"{ROOT}"' if os.name == "nt" else shlex.quote(str(ROOT))
    return f"cd {folder} && {python} scripts/manage_studio.py {action}"


@router.get("/info", response_model=StudioInfoResponse)
def studio_info() -> StudioInfoResponse:
    return StudioInfoResponse(
        version=get_version(),
        folder=str(ROOT),
        is_git_checkout=(ROOT / ".git").exists(),
        update_command=_command("update"),
        uninstall_command=_command("uninstall"),
    )


@router.post("/update-check", response_model=UpdateCheckResponse)
def check_for_update() -> UpdateCheckResponse:
    """Ask GitHub for the newest release. Runs only when the user presses the button."""

    try:
        release = latest_release()
    except StudioManageError as exc:
        raise _http_error(exc) from exc
    return UpdateCheckResponse(
        current=get_version(),
        latest=release.version,
        is_newer=is_newer(release, get_version()),
        page_url=release.page_url,
    )


@router.post("/pick-folder", response_model=PickFolderResponse)
def pick_studio_folder() -> PickFolderResponse:
    """Show the native folder chooser on the machine running the API."""

    return open_folder_picker("Choose a folder")


@router.post("/import/inspect", response_model=ImportPlanResponse)
def inspect_import(
    payload: SourceRequest,
    services: ApplicationServices = Depends(get_services),
    layout: StudioLayout = Depends(get_layout),
) -> ImportPlanResponse:
    """Show what an import would add. Nothing is written."""

    try:
        plan = plan_import(payload.source_path, layout, services.model_service.list_models())
    except StudioManageError as exc:
        raise _http_error(exc) from exc
    except OSError as exc:
        raise _http_error(StudioManageError("copy_failed", str(exc), status_code=500)) from exc
    return ImportPlanResponse(
        folder=str(plan.source.root),
        version=plan.source.version,
        works=plan.works,
        new_works=plan.new_works,
        projects=plan.projects,
        stories=plan.stories,
        loras=plan.loras,
        unfinished_jobs=plan.unfinished_jobs,
        unsafe_records=plan.unsafe_records,
        missing_files=plan.missing_files,
        copy_bytes=plan.copy_bytes,
        free_bytes=plan.free_bytes,
        models=[
            MovableModelResponse(
                model_id=move.manifest.public_model_id,
                display_name=move.manifest.display_name,
                size_bytes=move.size_bytes,
            )
            for move in plan.models
        ],
        settings_carried=sorted(plan.settings.carried),
        settings_kept=list(plan.settings.kept),
        settings_skipped=list(plan.settings.skipped),
    )


@router.post("/import", response_model=StudioTaskResponse, status_code=status.HTTP_202_ACCEPTED)
def start_import(
    payload: ImportRequest,
    services: ApplicationServices = Depends(get_services),
    layout: StudioLayout = Depends(get_layout),
    tasks: StudioTaskRunner = Depends(get_task_runner),
) -> StudioTaskResponse:
    manifests = services.model_service.list_models()
    names = {manifest.public_model_id: manifest.display_name for manifest in manifests}

    def work(progress: Any, cancelled: Any) -> dict[str, Any]:
        result = import_studio(
            payload.source_path,
            layout,
            manifests,
            include_settings=payload.include_settings,
            include_models=payload.include_models,
            progress=progress,
            cancelled=cancelled,
        )
        return {
            "works_added": result.works_added,
            "unfinished_jobs": result.unfinished_jobs,
            "unreadable_jobs": result.unreadable_jobs,
            "unsafe_records": result.unsafe_records,
            "settings_applied": list(result.settings_applied),
            "models_added": [names.get(item, item) for item in result.models_added],
            "models_failed": [names.get(item, item) for item in sorted(result.models_failed)],
        }

    try:
        return _task_response(tasks.start("import", work))
    except StudioManageError as exc:
        raise _http_error(exc) from exc


@router.post("/pack", response_model=StudioTaskResponse, status_code=status.HTTP_202_ACCEPTED)
def start_pack(
    payload: PackRequest,
    services: ApplicationServices = Depends(get_services),
    layout: StudioLayout = Depends(get_layout),
    tasks: StudioTaskRunner = Depends(get_task_runner),
) -> StudioTaskResponse:
    """Copy this Studio's works into a folder to carry to another computer."""

    manifests = services.model_service.list_models()

    def work(progress: Any, cancelled: Any) -> dict[str, Any]:
        folder = pack_studio(
            layout,
            payload.destination_path,
            manifests,
            include_models=payload.include_models,
            progress=progress,
            cancelled=cancelled,
        )
        return {"folder": str(folder)}

    try:
        return _task_response(tasks.start("pack", work))
    except StudioManageError as exc:
        raise _http_error(exc) from exc


@router.get("/task", response_model=StudioTaskResponse | None)
def current_task(
    tasks: StudioTaskRunner = Depends(get_task_runner),
) -> StudioTaskResponse | None:
    task = tasks.current()
    return _task_response(task) if task else None


@router.post("/task/cancel", response_model=StudioTaskResponse | None)
def cancel_task(
    tasks: StudioTaskRunner = Depends(get_task_runner),
) -> StudioTaskResponse | None:
    """Stop the running copy; what it added so far is removed again."""

    task = tasks.cancel()
    return _task_response(task) if task else None
