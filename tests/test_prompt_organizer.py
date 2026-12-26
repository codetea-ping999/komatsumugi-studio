"""Prompt organizer: framing table, language model answers, server access, API."""

from __future__ import annotations

from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from threading import Thread

from fastapi.testclient import TestClient
import pytest

from apps.api.main import create_app
from bootstrap import create_application_services
from core.prompting import PromptOrganizeError, local_llm, organize_prompt
from core.prompting.framing import FRAMING_CHOICES

PARTS = {
    "shot": "close-up",
    "subject": "a small robot keeping a lighthouse",
    "action": "waving",
    "setting": "stormy coast at night",
    "lighting": "warm lamp light",
    "style": "",
    "avoid": "text",
    "summary_ja": "灯台を守る小さなロボットが手を振る絵です。",
}


def _answer(**changes):
    return lambda system, prompt: json.dumps({**PARTS, **changes}, ensure_ascii=False)


def test_framing_goes_first_and_replaces_the_previous_choice() -> None:
    first = organize_prompt("a red fox", framing={"shot": "full"})
    assert first.prompt == "full body shot, head to feet in frame, a red fox"
    assert "cropped" in first.negative_prompt

    second = organize_prompt(
        first.prompt, negative_prompt=first.negative_prompt, framing={"shot": "face"}
    )
    assert second.prompt == "extreme close-up shot of the face, a red fox"
    assert second.negative_prompt == ""


def test_framing_only_touches_its_own_axis() -> None:
    result = organize_prompt("solo, a knight", framing={"angle": "low"}, tag_style=True)
    assert result.prompt == "from below, solo, a knight"


def test_without_a_language_model_japanese_is_reported() -> None:
    result = organize_prompt("灯台を守るロボット", framing={"shot": "wide"})
    assert result.prompt.endswith("灯台を守るロボット")
    assert result.warnings == ["japanese_left"]


def test_japanese_left_in_the_negative_prompt_is_reported() -> None:
    assert organize_prompt("a cat", negative_prompt="文字、透かし").warnings == ["japanese_left"]
    answer = json.dumps({"subject": "one cat", "avoid": "文字"}, ensure_ascii=False)
    assert organize_prompt("猫", ask=lambda *_: answer).warnings == ["japanese_left"]


def test_language_model_parts_are_ordered_and_picked_framing_wins() -> None:
    result = organize_prompt("灯台", framing={"shot": "full"}, ask=_answer())
    assert result.prompt == (
        "full body shot, head to feet in frame, a small robot keeping a lighthouse, "
        "waving, stormy coast at night, warm lamp light"
    )
    assert result.negative_prompt.startswith("text, ")
    assert result.summary_ja == PARTS["summary_ja"]
    assert result.warnings == []

    free = organize_prompt("灯台", ask=_answer(subject=["a robot", "a lamp"]))
    assert free.prompt.startswith("close-up, a robot, a lamp, waving")


def test_picked_axis_keeps_the_framing_the_idea_gives_for_the_others() -> None:
    ask = _answer(shot="full body shot", angle="from above", subject="a knight", action="")
    result = organize_prompt("騎士の全身", framing={"angle": "back"}, ask=ask)
    assert result.prompt.startswith("seen from behind, full body shot, a knight, ")
    assert "from above" not in result.prompt


def test_long_result_is_reported() -> None:
    result = organize_prompt("灯台", ask=_answer(setting="very " * 60 + "far coast"))
    assert result.warnings == ["too_long"]


def test_unusable_answer_is_asked_again_once() -> None:
    answers = iter(["sorry", json.dumps(PARTS)])
    assert organize_prompt("灯台", ask=lambda s, p: next(answers)).prompt.startswith("close-up")

    calls: list[str] = []

    def broken(system: str, prompt: str) -> str:
        calls.append(prompt)
        return '{"subject": ""}'

    with pytest.raises(PromptOrganizeError):
        organize_prompt("灯台", ask=broken)
    assert len(calls) == 2


@pytest.mark.parametrize("framing", [{"mood": "x"}, {"shot": "x"}])
def test_unknown_framing_is_rejected(framing: dict[str, str]) -> None:
    with pytest.raises(ValueError):
        organize_prompt("fox", framing=framing)


class _FakeLlm(BaseHTTPRequestHandler):
    strict = False
    requests: list[dict] = []
    auth: list[str | None] = []

    def _send(self, status: int, payload: object) -> None:
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        self.auth.append(self.headers.get("Authorization"))
        self._send(200, {"data": [{"id": "nomic-embed-text"}, {"id": "qwen3:8b"}]})

    def do_POST(self) -> None:
        payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.requests.append(payload)
        if self.strict and "response_format" in payload:
            self._send(400, {"error": "unknown field"})
            return
        content = "<think>{not json}</think>" + json.dumps(PARTS)
        self._send(200, {"choices": [{"message": {"content": content}}]})

    def log_message(self, *args: object) -> None:
        pass


@pytest.fixture
def fake_llm(monkeypatch: pytest.MonkeyPatch):
    _FakeLlm.requests, _FakeLlm.auth, _FakeLlm.strict = [], [], False
    server = HTTPServer(("127.0.0.1", 0), _FakeLlm)
    Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv("LOCAL_PROMPT_LLM_URL", f"http://127.0.0.1:{server.server_port}/v1")
    yield _FakeLlm
    server.shutdown()
    server.server_close()


@pytest.fixture
def client(tmp_path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("DB_PATH", str(tmp_path / "data" / "jobs.db"))
    monkeypatch.setenv("OUTPUT_DIR", str(tmp_path / "outputs"))
    for name in ("PROJECTS_DIR", "FEEDBACK_DIR", "BIBLE_DIR", "BATCHES_DIR", "STORIES_DIR"):
        monkeypatch.setenv(name, str(tmp_path / "data" / name.lower()))
    app = create_app(create_application_services(), start_job_runner=False)
    with TestClient(app) as test_client:
        yield test_client


@pytest.mark.parametrize("strict", [False, True])
def test_api_uses_the_running_server(client: TestClient, fake_llm, strict: bool) -> None:
    fake_llm.strict = strict
    helpers = client.get("/prompts/helpers").json()["servers"]
    assert helpers == [
        {"id": "configured", "name": "LOCAL_PROMPT_LLM_URL", "models": ["qwen3:8b"]}
    ]
    response = client.post(
        "/prompts/organize",
        json={
            "prompt": "灯台を守るロボット",
            "model_id": "anime-sdxl",
            "framing": {"shot": "full"},
            "helper": {"server_id": "configured", "model": "qwen3:8b"},
        },
    )
    assert response.status_code == 200, response.text
    assert response.json()["prompt"].startswith("full body, a small robot")
    assert "booru" in fake_llm.requests[-1]["messages"][0]["content"]
    assert len(fake_llm.requests) == (2 if strict else 1)


def test_api_without_a_server(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOCAL_PROMPT_LLM_URL", "http://127.0.0.1:9/v1")
    assert client.get("/prompts/helpers").json() == {"servers": []}
    plain = client.post("/prompts/organize", json={"prompt": "fox", "framing": {"shot": "face"}})
    assert plain.json()["prompt"] == "extreme close-up shot of the face, fox"
    helper = {"server_id": "configured", "model": "m"}
    failed = client.post("/prompts/organize", json={"prompt": "fox", "helper": helper})
    assert failed.status_code == 502
    unknown = client.post(
        "/prompts/organize",
        json={"prompt": "fox", "helper": {"server_id": "http://evil", "model": "m"}},
    )
    assert unknown.status_code == 502
    bad = client.post("/prompts/organize", json={"prompt": "fox", "framing": {"shot": "x"}})
    assert bad.status_code == 422


def test_remote_address_is_refused(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("ALLOW_REMOTE_TEXT_ENDPOINTS", raising=False)
    monkeypatch.setenv("LOCAL_PROMPT_LLM_URL", "http://example.com/v1")
    assert client.get("/prompts/helpers").status_code == 422


def test_api_key_goes_only_to_the_configured_server(
    fake_llm, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("LOCAL_TEXT_ENDPOINT_API_KEY", "secret")
    local_llm.find_servers()
    assert fake_llm.auth == ["Bearer secret"]

    url = local_llm._candidates()[0].base_url
    monkeypatch.delenv("LOCAL_PROMPT_LLM_URL")
    monkeypatch.setattr(local_llm, "_DEFAULT_SERVERS", (("ollama", "Ollama", url),))
    local_llm.find_servers()
    assert fake_llm.auth == ["Bearer secret", None]


def test_every_choice_has_both_wordings() -> None:
    for choices in FRAMING_CHOICES.values():
        for choice in choices.values():
            assert choice.caption and choice.tags


def test_default_model_is_a_mid_sized_one() -> None:
    names = ["qwen4:35b-a3b", "gpt-oss:20b", "gemma4:latest", "qwen3-coder:8b", "qwen2.5:14b"]
    assert sorted(names, key=local_llm._suitability) == [
        "qwen2.5:14b", "gemma4:latest", "gpt-oss:20b", "qwen4:35b-a3b", "qwen3-coder:8b",
    ]  # fmt: skip
