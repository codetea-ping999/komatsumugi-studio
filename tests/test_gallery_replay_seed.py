from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from apps.api.routes.gallery import ReuseAssetRequest, _build_reuse_request
from core.schemas import GenerationRequest


def fixture_source(seed: int | None):
    base = GenerationRequest(
        media_type="video", model_id="storyboard-video", prompt="A river at dawn",
        seed=42, output_format="gif", params={"duration_seconds": 4},
    )
    selected = base.model_copy(update={"seed": seed})
    asset = SimpleNamespace(
        id="asset-1", job_id="job-1", project_id=None, path="test.gif",
        metadata={"request_snapshot": selected.model_dump()},
    )
    services = SimpleNamespace(job_repository=SimpleNamespace(
        get=lambda _: SimpleNamespace(request=base),
    ))
    return asset, services


def test_same_seed_uses_the_exact_saved_64_bit_integer_for_the_selected_asset():
    seed = (1 << 62) + 17
    asset, services = fixture_source(seed)
    request, project = _build_reuse_request(
        asset, services, ReuseAssetRequest(action="rerun", seed_mode="same"),
    )
    assert project is None
    assert request.seed == seed
    assert request.prompt == "A river at dawn"
    assert request.params["duration_seconds"] == 4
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
    assert request.seed == 314159
