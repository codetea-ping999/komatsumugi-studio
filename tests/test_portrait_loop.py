import pytest
from pydantic import ValidationError

from types import SimpleNamespace
from threading import Event
from concurrent.futures import Future

from apps.api.routes.portrait_loop import Command, PortraitLoop
from core.schemas import GenerationRequest


def test_feedback_recovery_and_budget(tmp_path):
    request = GenerationRequest(
        media_type="image", model_id="noobai", prompt="portrait", params={"lora_scale": 0.75}
    )
    rows = {"source": SimpleNamespace(request=request)}

    def enqueue(key, req, project):
        assert key not in rows
        rows[key] = SimpleNamespace(id=key, status="queued", request=req)

    svc = SimpleNamespace(
        job_repository=SimpleNamespace(data_directory=tmp_path),
        output_dir=tmp_path / "images",
        project_repository=SimpleNamespace(create=lambda _: SimpleNamespace(id="p")),
        job_service=SimpleNamespace(get_job=rows.get, create_or_reuse_job=enqueue),
    )
    loop = PortraitLoop(svc)
    loop.sources["a"] = "source"
    loop.control(Command(action="start", names=["a"], limit=2))
    loop.step()
    loop = PortraitLoop(svc)
    loop.load()
    loop.sources["a"] = "source"
    loop.step()
    assert len(rows) == 2
    assert not loop.state["active"]

    def finish(score):
        job = rows[loop.state["pending"]]
        job.status = "succeeded"
        job.result = SimpleNamespace(
            outputs=["out"],
            metadata={
                "quality_report": {"quality_score": score, "metrics": {"brightness_mean": 50}}
            },
        )
        loop.step()

    finish(75)
    loop.step()
    assert loop.state["pending"] is None
    loop.control(Command(action="resume"))
    loop.step()
    new = rows[loop.state["pending"]].request
    assert new.prompt == "portrait" and new.params["lora_scale"] == 0.75
    finish(50)
    assert [item["score"] for item in loop.state["history"]] == [50, 75]
    assert not loop.state["active"] and loop.state["count"] == 2


def test_pause_serialized_after_submit(tmp_path):
    entered, release = Event(), Event()
    loop = PortraitLoop(
        SimpleNamespace(
            job_repository=SimpleNamespace(data_directory=tmp_path),
            job_service=None,
            output_dir=tmp_path / "images",
        )
    )

    def busy():
        entered.set()
        assert release.wait(5)

    loop.step = busy
    reply = Future()
    loop.thread.start()
    try:
        assert entered.wait(5)
        loop.commands.put((Command(action="pause"), reply))
        assert not reply.done()
        release.set()
        assert not reply.result(5)["active"]
    finally:
        release.set()
        loop.stop.set()
        loop.thread.join(5)
    assert not loop.thread.is_alive()


@pytest.mark.parametrize("limit", [0, 25])
def test_unbounded_batches_are_rejected(limit):
    with pytest.raises(ValidationError):
        Command(action="start", names=["original"], limit=limit)


def test_catalog_uses_only_human_approved_all_ages_work(tmp_path):
    import json

    adapter = tmp_path / "fixture.safetensors"
    adapter.touch()
    source = SimpleNamespace(
        status="succeeded",
        media_type="image",
        id="source",
        request=GenerationRequest(
            media_type="image",
            model_id="noobai",
            prompt="an original portrait",
            params={"lora_path": str(adapter)},
        ),
    )
    svc = SimpleNamespace(
        job_repository=SimpleNamespace(data_directory=tmp_path),
        job_service=SimpleNamespace(get_job=lambda _: source),
    )
    catalog = tmp_path / "synthetic-catalog.json"
    catalog.write_text(
        json.dumps(
            [
                {"character": "accepted", "rating": "全年齢", "approved": True, "job_id": "source"},
                {"character": "unreviewed", "rating": "全年齢", "job_id": "source"},
                {
                    "character": "not-all-ages",
                    "rating": "restricted",
                    "approved": True,
                    "job_id": "source",
                },
            ]
        ),
        encoding="utf8",
    )
    loop = PortraitLoop(svc, catalog)
    loop.load()
    assert loop.sources == {"accepted": "source"}
