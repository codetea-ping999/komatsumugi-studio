from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from apps.api.routes.gallery import ReuseAssetRequest, _build_reuse_request
from core.schemas import GenerationRequest


def fixture_source(seed: int | None):
    base = GenerationRequest(
        media_type="video",
        model_id="storyboard-video",
        prompt="A river at dawn",
        seed=42,
        output_format="gif",
        negative_prompt="blur",
        params={
            "duration_seconds": 4,
            "width": 640,
            "height": 384,
            "steps": 18,
            "lora_path": "fixture.safetensors",
            "lora_scale": 0.75,
        },
    )
    selected = base.model_copy(update={"seed": seed})
    asset = SimpleNamespace(
        id="asset-1",
        job_id="job-1",
        project_id=None,
        path="test.gif",
        metadata={"request_snapshot": selected.model_dump()},
    )
    services = SimpleNamespace(
        job_repository=SimpleNamespace(
            get=lambda _: SimpleNamespace(request=base),
        )
    )
    return asset, services


@pytest.mark.parametrize("seed", [0, (1 << 62) + 17])
def test_same_seed_uses_the_exact_saved_integer_for_the_selected_asset(seed):
    asset, services = fixture_source(seed)
    request, project = _build_reuse_request(
        asset,
        services,
        ReuseAssetRequest(action="rerun", seed_mode="same"),
    )
    assert project is None
    assert request.seed == seed
    assert request.prompt == "A river at dawn"
    assert request.negative_prompt == "blur"
    assert request.model_id == "storyboard-video"
    assert request.output_format == "gif"
    assert request.params["duration_seconds"] == 4
    assert {
        key: request.params[key] for key in ("width", "height", "steps", "lora_path", "lora_scale")
    } == {
        "width": 640,
        "height": 384,
        "steps": 18,
        "lora_path": "fixture.safetensors",
        "lora_scale": 0.75,
    }
    assert request.params["source_asset_id"] == "asset-1"


def test_same_seed_reports_missing_source_seed_without_falling_back_to_another_take():
    asset, services = fixture_source(None)
    with pytest.raises(HTTPException) as caught:
        _build_reuse_request(asset, services, ReuseAssetRequest(seed_mode="same"))
    assert caught.value.status_code == 422
    assert caught.value.detail["code"] == "source_seed_unavailable"


def test_existing_rerun_without_same_mode_still_uses_a_new_seed(monkeypatch):
    asset, services = fixture_source(17)
    monkeypatch.setattr("apps.api.routes.gallery.secrets.randbits", lambda _: 314159)
    request, _ = _build_reuse_request(asset, services, ReuseAssetRequest(action="rerun"))
    exact, _ = _build_reuse_request(
        asset, services, ReuseAssetRequest(action="rerun", seed_mode="same")
    )
    assert request.model_dump() == exact.model_copy(update={"seed": 314159}).model_dump()
    assert request.params["source_asset_id"] == asset.id
