from fastapi.testclient import TestClient

from apps.api.main import create_app
from bootstrap import create_application_services


def test_gallery_names_the_model_that_ran_when_none_was_requested(tmp_path):
    services = create_application_services(
        db_path=tmp_path / "jobs.db", output_dir=tmp_path / "outputs"
    )
    client = TestClient(create_app(services, start_job_runner=False))
    response = client.post(
        "/generate/video",
        json={"prompt": "blue sky", "params": {"duration_seconds": 2, "fps": 6}},
    )
    assert response.status_code == 201
    assert services.job_runner.run_once() is not None
    assert client.get("/gallery").json()[0]["model_id"] == "storyboard-video"


def test_gallery_tags_are_persistent_and_filtered_before_paging(tmp_path, monkeypatch):
    services = create_application_services(
        db_path=tmp_path / "jobs.db", output_dir=tmp_path / "outputs"
    )
    client = TestClient(create_app(services, start_job_runner=False))
    for prompt in ("blue sky", "clouds"):
        response = client.post(
            "/generate/video",
            json={
                "prompt": prompt,
                "model_id": "storyboard-video",
                "output_format": "gif",
                "params": {"duration_seconds": 2, "fps": 6},
            },
        )
        assert response.status_code == 201
        assert services.job_runner.run_once() is not None
    newer, older = client.get("/gallery").json()
    url = f"/gallery/{older['asset_id']}"
    tags = ["character:アオ", "category:風景", "夜"]
    saved = client.patch(url + "/tags", json={"tags": [*tags, " 夜 "]})
    assert saved.json()["tags"] == tags
    assert client.get(url).json()["tags"] == tags
    assert client.get("/gallery", params={"q": "アオ"}).json()[0]["tags"] == tags
    for target, keyword in [("exact", "#アオ"), ("tag", "ア"), ("prompt", "BLUE")]:
        result = client.get("/gallery/browse", params={"target": target, "q": keyword})
        assert result.json()["items"] == [saved.json()]
    assert client.get("/gallery/browse?target=exact&q=blue").json()["total"] == 0
    assert client.get("/gallery/browse?target=model&q=storyboard&days=7").json()["total"] == 2
    oldest = client.get("/gallery/browse?order=oldest&limit=1").json()
    assert oldest["items"] == [saved.json()]
    first = client.get("/gallery/browse?limit=1").json()
    assert first["items"] == [newer]
    assert first["tag_counts"] == dict.fromkeys(tags, 1)
    assert first["untagged_count"] == 1
    page = client.get("/gallery/browse", params={"tag": tags[:2], "limit": 1}).json()
    assert page["items"] == [saved.json()]
    assert page["related_counts"] == {"夜": 1}
    assert page["cover_path"] == older["preview_path"]
    assert first["related_counts"] == {}
    assert client.get("/gallery/browse", params={"tag": [tags[0], "missing"]}).json()["total"] == 0
    assert client.get("/gallery/browse?untagged=true").json()["items"] == [newer]
    assert client.get("/gallery/browse?offset=1").json()["items"] == page["items"]
    assert client.patch(url + "/tags", json={"tags": [" "]}).status_code == 422
    assert client.patch(url + "/tags", json={"tags": []}).json()["tags"] == []
    assert client.patch("/gallery/absent/tags", json={"tags": []}).status_code == 404
    bulk = client.patch("/gallery/tags/bulk", json={
        "asset_ids": [older["asset_id"], newer["asset_id"]], "add": ["旅行"],
    })
    assert bulk.status_code == 200
    assert bulk.json()["updated_count"] == 2
    list_calls = 0
    original_list_all = services.asset_repository.list_all

    def counted_list_all(**kwargs):
        nonlocal list_calls
        list_calls += 1
        return original_list_all(**kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(services.asset_repository, "list_all", counted_list_all)
        preview = client.post("/gallery/tags/rename", json={
            "old_tag": "旅行", "new_tag": "旅", "dry_run": True,
        })
    assert list_calls == 1
    assert preview.json()["affected_count"] == 2
    assert preview.json()["updated_count"] == 0
    unchanged = client.post("/gallery/tags/rename", json={
        "old_tag": "旅行", "new_tag": "旅行", "dry_run": True,
    })
    assert unchanged.json()["affected_count"] == 0
    assert client.get(url).json()["tags"] == ["旅行"]
    actual = client.post("/gallery/tags/rename", json={"old_tag": "旅行", "new_tag": "旅"})
    assert actual.json()["updated_count"] == 2
    assert client.get(url).json()["tags"] == ["旅"]
    assert client.post("/gallery/tags/rename", json={
        "old_tag": "character:", "new_tag": "旅",
    }).status_code == 422
