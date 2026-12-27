from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import HTTPException

from apps.api.routes import gallery
from apps.api.routes.gallery import (
    ReuseAssetRequest,
    VariationPlanRequest,
    _build_reuse_request,
    plan_gallery_variation,
)
from core.schemas import GenerationRequest


def saved(media_type: str = "image", **params: Any):
    request = GenerationRequest(
        media_type=media_type,
        model_id="sdxl",
        prompt="a teapot",
        negative_prompt="blur",
        seed=7,
        output_format="png",
        params={"width": 640, "steps": 9, "variation_count": 4, **params},
    )
    asset = SimpleNamespace(
        id="asset-1",
        job_id="job-1",
        project_id=None,
        path="a.png",
        media_type=media_type,
        metadata={"request_snapshot": request.model_dump()},
    )
    return asset, SimpleNamespace(
        asset_repository=SimpleNamespace(get=lambda key: asset if key == asset.id else None),
        job_repository=SimpleNamespace(get=lambda _: SimpleNamespace(request=request)),
    )


def test_an_accepted_plan_changes_only_prompt_strength_and_seed(monkeypatch) -> None:
    asset, services = saved(lora_path="style.safetensors", lora_scale=0.5)
    calls = []

    def chat(*args: str) -> str:
        calls.append(args[:2])
        return '{"look": "sidelight", "strength": 1.1}'

    monkeypatch.setattr(gallery.local_llm, "chat", chat)
    plan = plan_gallery_variation(
        asset.id,
        VariationPlanRequest(helper={"server_id": "ollama", "model": "m"}),
        services,
    )
    assert calls == [("ollama", "m")]
    assert plan.used_helper and plan.lora_scale == 0.55

    request, _ = _build_reuse_request(
        asset,
        services,
        ReuseAssetRequest(
            action="rerun",
            prompt=plan.prompt,
            params={"variation_count": 1, "lora_scale": plan.lora_scale},
        ),
    )
    assert request.prompt == plan.prompt and request.prompt.endswith(", a teapot")
    assert request.seed != 7
    assert (request.negative_prompt, request.model_id) == ("blur", "sdxl")
    assert request.params | {"width": 640, "steps": 9, "variation_count": 1} == request.params
    assert request.params["lora_path"] == "style.safetensors"


def test_no_language_model_is_called_unless_asked(monkeypatch) -> None:
    monkeypatch.setattr(gallery.local_llm, "chat", lambda *_: pytest.fail("called"))
    asset, services = saved(lora_scale=None)
    plan = plan_gallery_variation(asset.id, VariationPlanRequest(avoid="sidelight"), services)
    assert plan.look != "sidelight"
    assert plan.lora_scale is None and not plan.used_helper


def test_unknown_and_non_image_assets_are_refused() -> None:
    asset, services = saved("video")
    for asset_id, code in ((asset.id, 422), ("missing", 404)):
        with pytest.raises(HTTPException) as caught:
            plan_gallery_variation(asset_id, VariationPlanRequest(), services)
        assert caught.value.status_code == code
