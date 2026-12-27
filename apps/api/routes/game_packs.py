"""Bundle library items for a game engine."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field, model_validator

from apps.api.dependencies import get_services
from apps.api.export_paths import exports_root
from bootstrap import ApplicationServices
from core.assets import Asset
from core.game_pack import build_game_pack
from core.models import ModelManifest

router = APIRouter(prefix="/game-packs", tags=["game-packs"])

MAX_PACK_ASSETS = 500


class GamePackRequest(BaseModel):
    """Either a list of library items or a whole project."""

    model_config = ConfigDict(extra="forbid")

    engine: Literal["unity", "unreal", "godot"]
    name: str = Field(default="", max_length=80)
    asset_ids: list[str] = Field(default_factory=list, max_length=MAX_PACK_ASSETS)
    project_id: str | None = None

    @model_validator(mode="after")
    def _one_scope(self) -> "GamePackRequest":
        if bool(self.asset_ids) == bool(self.project_id):
            raise ValueError("Give either asset_ids or project_id.")
        return self


class SkippedItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    asset_id: str
    title: str
    format: str
    reason: Literal["missing_file", "unsupported_format"]


class GamePackResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    pack_path: str = Field(min_length=1)
    asset_count: int = Field(ge=1)
    file_count: int = Field(ge=1)
    size_bytes: int = Field(ge=1)
    skipped: list[SkippedItem]
    non_commercial: list[str] = Field(
        description="Titles of packed items whose model forbids commercial use."
    )
    unknown_terms: list[str] = Field(
        description="Titles of packed items whose licence the Studio does not know."
    )


@router.post("", response_model=GamePackResponse, status_code=status.HTTP_201_CREATED)
def create_game_pack(
    request: GamePackRequest,
    services: ApplicationServices = Depends(get_services),
) -> GamePackResponse:
    name = request.name.strip()
    assets: list[Asset]
    if request.project_id:
        project = services.project_repository.get(request.project_id)
        if project is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")
        name = name or project.name
        assets = services.asset_repository.list_all(project_id=project.id)
        if len(assets) > MAX_PACK_ASSETS:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail={
                    "code": "game_pack_too_large",
                    "message": f"A pack holds at most {MAX_PACK_ASSETS} items.",
                },
            )
        # Oldest first, so numbering stays put when new items are added later.
        assets.sort(key=lambda asset: (asset.created_at, asset.id))
    else:
        assets = []
        for asset_id in dict.fromkeys(request.asset_ids):
            asset = services.asset_repository.get(asset_id)
            if asset is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND, detail="Gallery asset not found"
                )
            assets.append(asset)

    def find_manifest(model_id: str) -> ModelManifest | None:
        try:
            return services.model_service.registry.get(
                services.model_service.resolver.resolve_manifest_id(model_id)
            )
        except LookupError:
            return None

    try:
        summary = build_game_pack(
            assets,
            destination_dir=exports_root(services) / "game",
            name=name or "Game pack",
            engine=request.engine,
            find_asset=services.asset_repository.get,
            find_manifest=find_manifest,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail={
                "code": "game_pack_empty",
                "message": "None of these items can be used in this engine.",
            },
        ) from exc
    skipped_ids = {item["asset_id"] for item in summary.skipped}
    for asset in assets:
        if asset.id not in skipped_ids:
            services.asset_repository.record_export(asset.id, str(summary.path))
    return GamePackResponse(
        pack_path=str(summary.path),
        asset_count=summary.asset_count,
        file_count=summary.file_count,
        size_bytes=summary.size_bytes,
        skipped=[SkippedItem.model_validate(item) for item in summary.skipped],
        non_commercial=summary.non_commercial,
        unknown_terms=summary.unknown_terms,
    )


__all__ = ["GamePackRequest", "GamePackResponse", "router"]
