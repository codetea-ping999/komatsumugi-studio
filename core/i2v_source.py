"""Resolve a project-owned Gallery image for first-frame conditioning."""

from __future__ import annotations

import re
from pathlib import Path
from typing import TYPE_CHECKING

from PIL import Image, ImageOps

from core.reference_capabilities import MissingReferenceAssetError, UnsupportedReferenceError

if TYPE_CHECKING:
    from core.assets import AssetRepository
    from core.schemas import GenerationRequest

_IMAGE_ASSET_ID = re.compile(r"[a-zA-Z0-9_-]{1,128}")
_IMAGE_MAX_PIXELS = 24_000_000
_I2V_PARAMS = {
    "width": 720,
    "height": 480,
    "num_frames": 49,
    "num_inference_steps": 20,
    "guidance_scale": 6.0,
    "fps": 8,
    "output_format": "mp4",
}


def validate_image_to_video_source(
    request: GenerationRequest,
    repository: AssetRepository | None,
    project_id: str | None,
) -> Path:
    """Check the request and return only a trusted project-owned local path."""

    if request.media_type != "video" or request.task_type != "image-to-video":
        raise UnsupportedReferenceError("A source image requires the image-to-video task.")
    asset_id = request.source_asset_id
    if not isinstance(asset_id, str) or not _IMAGE_ASSET_ID.fullmatch(asset_id):
        raise MissingReferenceAssetError("Choose one Gallery image as the video's first frame.")
    if request.references:
        raise UnsupportedReferenceError("Image-to-video uses one source_asset_id, not references.")
    if not request.prompt.strip():
        raise UnsupportedReferenceError("Describe the motion you want to create.")
    if request.output_format and request.output_format.lower() != "mp4":
        raise UnsupportedReferenceError("CogVideoX image-to-video supports MP4 only.")
    for key, value in request.params.items():
        if key not in _I2V_PARAMS or value != _I2V_PARAMS[key]:
            raise UnsupportedReferenceError(
                "The image-to-video pilot uses a fixed 720×480, 49-frame, 8 fps profile."
            )
    asset = repository.get(asset_id) if repository is not None else None
    if not asset or asset.project_id != project_id or asset.media_type != "image":
        raise MissingReferenceAssetError("The source image is unavailable in this project.")
    path = Path(asset.path)
    if not path.is_file():
        raise MissingReferenceAssetError("The source image file is missing.")
    return path


def load_first_frame(path: Path) -> Image.Image:
    """Decode before taking the model lease, preserving aspect ratio."""

    try:
        with Image.open(path) as original:
            if original.width * original.height > _IMAGE_MAX_PIXELS:
                raise MissingReferenceAssetError("The source image is larger than 24 megapixels.")
            if getattr(original, "n_frames", 1) != 1:
                raise MissingReferenceAssetError("Choose a still image, not an animation.")
            image = ImageOps.exif_transpose(original).convert("RGB")
            return ImageOps.fit(image, (720, 480), method=Image.Resampling.LANCZOS)
    except (OSError, Image.DecompressionBombError) as exc:
        raise MissingReferenceAssetError("The source image could not be decoded.") from exc


def image_to_video_profile() -> dict[str, object]:
    return dict(_I2V_PARAMS)


__all__ = ["validate_image_to_video_source", "load_first_frame", "image_to_video_profile"]
