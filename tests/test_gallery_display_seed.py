from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from apps.api.main import create_app
from bootstrap import create_application_services
from core.jobs.schemas import JobRecord
from core.schemas import GenerationRequest, GenerationResult


@pytest.mark.parametrize("seed", [0, 9_223_372_036_854_775_807, None])
def test_detail_exposes_exact_decimal_seed_without_changing_legacy_schema(tmp_path, seed):
    svc = create_application_services(
        db_path=tmp_path / "data/jobs.db", output_dir=tmp_path / "outputs/images"
    )
    f = svc.output_dir / "fixture.png"
    f.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", (8, 8), "red").save(f)
    now = datetime.now(timezone.utc)
    job = JobRecord(
        id="job_fixture",
        media_type="image",
        status="succeeded",
        request=GenerationRequest(
            media_type="image", model_id="fixture", prompt="Synthetic", seed=seed
        ),
        result=GenerationResult(job_id="job_fixture", status="succeeded", outputs=[str(f)]),
        created_at=now,
        updated_at=now,
    )
    svc.job_repository.create(job)
    (asset,) = svc.asset_repository.sync_job(job)
    client = TestClient(create_app(svc, start_job_runner=False))
    response = client.get(f"/gallery/{asset.id}")
    assert response.status_code == 200
    data = response.json()
    assert data["seed"] is None
    assert data["request_snapshot"]["seed"] == seed
    assert data["seed_decimal"] == (str(seed) if seed is not None else None)
