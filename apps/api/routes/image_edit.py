"""Bounded, local image-edit input; no direct paths or external providers."""

from __future__ import annotations

import base64
import binascii
from io import BytesIO
from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request
from PIL import Image, ImageOps
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from starlette.concurrency import run_in_threadpool

from apps.api.dependencies import get_services
from apps.api.routes.jobs import CreateJobResponse
from apps.api.routes.models import supports_image_edit
from bootstrap import ApplicationServices
from core.assets import Asset
from core.models import evaluate_manifest_readiness
from core.reference_capabilities import (
    MissingReferenceAssetError,
    ReferenceImageInput,
    UnsupportedReferenceError,
)
from core.schemas import GenerationRequest

router = APIRouter()
IMAGE_EDIT_SOURCE_KIND = "image-edit-source"
MAX_IMAGE_BYTES = 5 * 1024 * 1024
MAX_BASE64_CHARS = ((MAX_IMAGE_BYTES + 2) // 3) * 4
MAX_IMAGE_EDIT_BODY_BYTES = MAX_BASE64_CHARS + 16_384
MAX_SOURCE_PIXELS = 12_000_000
MAX_SOURCE_SIDE = 4096


class ImageEditRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    prompt: str = Field(min_length=1, max_length=2000)
    model_id: str = Field(min_length=1, max_length=128)
    project_id: str | None = Field(default=None, pattern=r"^[a-zA-Z0-9_-]{1,128}$")
    asset_id: str | None = Field(default=None, pattern=r"^[a-zA-Z0-9_-]{1,128}$")
    image_base64: str | None = Field(default=None, min_length=1, max_length=MAX_BASE64_CHARS)


def _import_source_image(
    services: ApplicationServices, encoded: str, project_id: str | None
) -> Asset:
    try:
        decoded = base64.b64decode(encoded, validate=True)
        if len(decoded) > MAX_IMAGE_BYTES:
            raise HTTPException(status_code=413, detail="Local image must be 5 MiB or less.")
        with Image.open(BytesIO(decoded), formats=["PNG", "JPEG", "WEBP"]) as image:
            if (
                image.width * image.height > MAX_SOURCE_PIXELS
                or max(image.size) > MAX_SOURCE_SIDE
                or getattr(image, "n_frames", 1) != 1
            ):
                raise HTTPException(
                    status_code=422,
                    detail="Choose a still image under 12 megapixels and 4096 pixels per side.",
                )
            normalized = ImageOps.exif_transpose(image).convert("RGB")
            # Re-encode pixels only (no original path, EXIF or embedded metadata).
            clean_image = Image.new("RGB", normalized.size)
            clean_image.paste(normalized)
    except (binascii.Error, OSError, ValueError, SyntaxError, Image.DecompressionBombError):
        raise HTTPException(status_code=422, detail="Choose a valid PNG, JPEG or WebP image.") from None

    asset_id = f"image_edit_source_{uuid4().hex}"
    # Input references are deliberately outside the /outputs static mount.
    source_dir = (services.asset_repository.asset_dir.parent / "image-edit-inputs").resolve()
    if source_dir.is_relative_to(services.output_dir.resolve().parent):
        raise HTTPException(status_code=503, detail="Private storage for local image edits is not available.")
    source_dir.mkdir(parents=True, exist_ok=True)
    path = source_dir / f"{asset_id}.png"
    with path.open("xb") as handle:
        clean_image.save(handle, format="PNG")
    return services.asset_repository.create_or_update(
        Asset(
            id=asset_id,
            job_id=asset_id,
            project_id=project_id,
            media_type="image",
            kind=IMAGE_EDIT_SOURCE_KIND,
            title="Local image edit source",
            prompt="",
            model_id="local-image-import",
            path=str(path.resolve()),
            metadata={"origin": "local_image_import"},
        )
    )


def _queue_image_edit(
    services: ApplicationServices, edit: ImageEditRequest
) -> CreateJobResponse:
    prompt = edit.prompt.strip()
    if not prompt or bool(edit.asset_id) == bool(edit.image_base64):
        raise HTTPException(
            status_code=422, detail="Choose exactly one source image and enter an edit instruction."
        )
    try:
        manifest = services.model_service.get_manifest(edit.model_id, "image", "text-to-image")
    except LookupError:
        raise HTTPException(status_code=422, detail="Select an available local image-editing model.") from None
    if not supports_image_edit(manifest) or not evaluate_manifest_readiness(manifest).is_ready:
        raise HTTPException(status_code=422, detail="The selected model cannot edit images or is not ready.")
    capability = manifest.reference_capability
    assert capability is not None

    project_id = edit.project_id
    if edit.asset_id is not None:
        source = services.asset_repository.get(edit.asset_id)
        if source is None or source.media_type != "image" or not Path(source.path).is_file():
            raise HTTPException(status_code=404, detail="The saved source image is no longer available.")
        if project_id is not None and project_id != source.project_id:
            raise HTTPException(status_code=422, detail="The source image belongs to a different project.")
        project_id = source.project_id
    else:
        assert edit.image_base64 is not None
        source = None
    if project_id and services.project_repository.get(project_id) is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    if source is None:
        assert edit.image_base64 is not None
        source = _import_source_image(services, edit.image_base64, project_id)

    role = "character" if "character" in capability.supported_roles else capability.supported_roles[0]
    strength = min(max(0.6, capability.min_strength), capability.max_strength)
    request = GenerationRequest(
        media_type="image",
        model_id=manifest.public_model_id,
        prompt=prompt,
        output_format="png",
        params={"source_asset_id": source.id, "image_edit": True, "variation_count": 1},
        references=[ReferenceImageInput(asset_id=source.id, role=role, strength=strength)],
    )
    try:
        job = services.job_service.create_job(request, project_id=project_id)
    except (UnsupportedReferenceError, MissingReferenceAssetError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if project_id is not None:
        services.project_repository.add_job(project_id, job.id)
    return CreateJobResponse(job_id=job.id, status=job.status)


@router.post("/image/edit", response_model=CreateJobResponse, status_code=201)
async def edit_image(
    request: Request, services: ApplicationServices = Depends(get_services)
) -> CreateJobResponse:
    # Cap streamed bytes before parsing JSON; reject oversized chunked bodies too.
    if request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/json":
        raise HTTPException(status_code=415, detail="Use an application/json image edit request.")
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > MAX_IMAGE_EDIT_BODY_BYTES:
            raise HTTPException(status_code=413, detail="Local image must be 5 MiB or less.")
        data.extend(chunk)
    try:
        edit = ImageEditRequest.model_validate_json(data)
    except ValidationError:
        # Do not return input text or the Base64 image in validation errors.
        raise HTTPException(status_code=422, detail="Invalid source image, model or edit instruction.") from None
    return await run_in_threadpool(_queue_image_edit, services, edit)
