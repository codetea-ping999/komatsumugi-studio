"""Local, general-audience publication preparation (no posting integration)."""

from __future__ import annotations

from pathlib import Path
import re
import tempfile
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request
from PIL import Image, ImageOps, UnidentifiedImageError
from pydantic import BaseModel, ConfigDict, Field

from apps.api.dependencies import get_services
from bootstrap import ApplicationServices
from core.assets import Asset

router = APIRouter(prefix="/gallery", tags=["publication"])
_LOOPBACK = {"127.0.0.1", "localhost", "::1"}
_MAX_SOURCE_BYTES = 64 * 1024 * 1024
_MAX_PIXELS = 20_000_000
_MAX_CAPTION = 4_000
_RESTRICTED = {
    "adult", "explicit", "mature", "nsfw", "private", "r18", "restricted",
    "review", "sensitive", "unapproved", "withheld", "成人向け", "非公開", "要確認",
}


class PublicationPackageRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    caption: str = Field(max_length=_MAX_CAPTION)
    confirms_general_audience: Literal[True]
    confirms_publication_rights: Literal[True]


class PublicationPackageResponse(BaseModel):
    package_directory: str
    image_file: Literal["image.png"] = "image.png"
    caption_file: Literal["caption.txt"] = "caption.txt"


def _locally_connected(request: Request) -> None:
    if (
        not request.client
        or request.client.host not in {"127.0.0.1", "::1"}
        or request.url.hostname not in _LOOPBACK
    ):
        raise HTTPException(403, "Publication preparation is available only on this device.")


def _known_restricted(asset: Asset) -> bool:
    for key in ("adult", "nsfw", "private", "restricted", "withheld"):
        if asset.metadata.get(key) is True:
            return True
    if asset.metadata.get("publication_allowed") is False:
        return True
    for value in (
        *asset.tags,
        *(asset.metadata.get(key) for key in (
            "rating", "content_rating", "visibility", "audience", "publication_status",
        )),
    ):
        if not isinstance(value, str):
            continue
        tag = value.casefold().strip().removeprefix("#")
        for label in (tag, tag.rsplit(":", 1)[-1]):
            if label.replace("-", "").replace("_", "").replace(" ", "") in _RESTRICTED:
                return True
    return False


def _publication_source(asset: Asset, services: ApplicationServices) -> Path:
    if asset.media_type != "image":
        raise HTTPException(415, "Publication preparation currently supports still images only.")
    if _known_restricted(asset):
        raise HTTPException(403, "Private, restricted, or unapproved images cannot be prepared here.")
    try:
        source_path = Path(asset.path)
        if source_path.is_symlink():
            raise FileNotFoundError
        source = source_path.resolve(strict=True)
        source.relative_to(services.output_dir.resolve())
        if not source.is_file() or source.stat().st_size > _MAX_SOURCE_BYTES:
            raise FileNotFoundError
    except (OSError, RuntimeError, ValueError):
        raise HTTPException(404, "A supported local Studio image is not available.") from None
    return source


def _clean_png(source: Path, destination: Path) -> None:
    try:
        with Image.open(source, formats=("PNG", "JPEG", "WEBP")) as original:
            if original.width * original.height > _MAX_PIXELS or getattr(original, "is_animated", False):
                raise HTTPException(415, "Image pixel size or animation is not supported.")
            corrected = ImageOps.exif_transpose(original)
            try:
                # Start from a blank image rather than allowing decoder info,
                # EXIF, ICC, PNG text, XMP, or format-specific info to travel.
                alpha = "A" in corrected.getbands() or "transparency" in corrected.info
                mode = "RGBA" if alpha else "RGB"
                with Image.new(mode, corrected.size) as cleaned, corrected.convert(mode) as pixels:
                    cleaned.paste(pixels)
                    cleaned.save(destination, format="PNG")
            finally:
                if corrected is not original:
                    corrected.close()
    except (UnidentifiedImageError, Image.DecompressionBombError, SyntaxError, ValueError):
        raise HTTPException(415, "The selected image could not be safely prepared.") from None
    except OSError as exc:
        # Pillow raises OSError on partial/corrupt images. Distinguish actual
        # filesystem errors (disk full, permission denied) from decoder errors.
        if exc.errno is None:
            raise HTTPException(415, "The selected image could not be safely prepared.") from None
        raise


@router.post("/{asset_id}/publish-package", response_model=PublicationPackageResponse, status_code=201)
def prepare_publication_package(
    asset_id: str,
    req: PublicationPackageRequest,
    request: Request,
    services: ApplicationServices = Depends(get_services),
) -> PublicationPackageResponse:
    _locally_connected(request)
    if re.fullmatch(r"asset_[0-9a-f]{24}", asset_id) is None:
        raise HTTPException(404, "Gallery asset not found.")
    asset = services.asset_repository.get(asset_id)
    if asset is None:
        raise HTTPException(404, "Gallery asset not found.")
    source = _publication_source(asset, services)

    # Persist outside the /outputs static mount so preparing an export never
    # exposes it through a static URL. The configured local data dir owns it.
    package_root = services.asset_repository.asset_dir.parent.resolve() / "publication-prep"
    try:
        if package_root.is_symlink() or package_root.is_relative_to(services.output_dir.parent.resolve()):
            raise OSError("Unsafe publication directory")
        package_root.mkdir(mode=0o700, exist_ok=True)
        package = package_root / f"publication-{uuid4().hex}"
        with tempfile.TemporaryDirectory(prefix=".tmp-", dir=package_root) as directory:
            stage = Path(directory) / "package"
            stage.mkdir(mode=0o700)
            _clean_png(source, stage / "image.png")
            # Use only the user's caption, never the source prompt by default.
            with (stage / "caption.txt").open("x", encoding="utf-8", newline="\n") as file:
                file.write(req.caption)
            # No second completed package is exposed when either write fails.
            if package.exists():
                raise FileExistsError
            stage.rename(package)
    except OSError:
        raise HTTPException(500, "Could not save the local publication package.") from None
    return PublicationPackageResponse(package_directory=str(package))
