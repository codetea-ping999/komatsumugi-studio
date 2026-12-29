from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient

from apps.api.main import create_app
from bootstrap import create_application_services
from core.assets import Asset
from core.related_works import find_related_works


def work(index: int, prompt: str, *, tags=(), parent=None, media_type="image"):
    return Asset(
        id=f"asset-{index}", job_id=f"job-{index}", project_id=None, media_type=media_type,
        kind="output", title=prompt, prompt=prompt, model_id="m", path=f"{index}.png",
        parent_asset_id=parent, tags=list(tags),
        created_at=datetime(2026, 12, 1, tzinfo=timezone.utc) + timedelta(hours=index),
    )


def test_characters_come_first_then_takes_tags_and_words():
    source = work(1, "夕焼けの港町、灯台", tags=["character:アオ", "風景"])
    rows = find_related_works(source, [
        source,
        work(2, "雪の森"),
        work(3, "夕焼けの灯台"),
        work(4, "山", tags=["風景"], media_type="video"),
        work(5, "別の絵", parent="asset-1"),
        work(6, "教室", tags=["character:アオ"], media_type="3d"),
    ])
    assert [(row.asset.id, row.reason) for row in rows] == [
        ("asset-6", "character"), ("asset-5", "take"), ("asset-4", "tag"), ("asset-3", "words"),
    ]


def test_takes_of_one_source_are_related_and_newest_wins_a_tie():
    rows = find_related_works(
        work(3, "", parent="asset-1"),
        [work(1, ""), work(2, "", parent="asset-1"), work(4, "", parent="other")],
    )
    assert [row.asset.id for row in rows] == ["asset-2", "asset-1"]


def test_related_endpoint(tmp_path):
    services = create_application_services(
        db_path=tmp_path / "jobs.db", output_dir=tmp_path / "outputs"
    )
    client = TestClient(create_app(services, start_job_runner=False))
    for prompt in ("harbor, sunset", "harbor, night"):
        client.post("/generate/3d", json={"prompt": prompt, "params": {}})
        assert services.job_runner.run_once() is not None
    first = client.get("/gallery").json()[0]
    rows = client.get(f"/gallery/{first['asset_id']}/related").json()
    assert [(row["reason"], row["item"]["prompt"]) for row in rows] == [
        ("words", "harbor, sunset")
    ]
    assert client.get("/gallery/absent/related").status_code == 404
