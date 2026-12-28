"""Tests for the OpenAI-compatible text endpoint (Ollama, LM Studio, vLLM)."""

from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest

from core.model_readiness import (
    STATUS_CONFIGURED,
    STATUS_INVALID_CONFIGURATION,
    STATUS_MISSING_FILES,
    STATUS_NOT_RUNNING,
    STATUS_READY,
    evaluate_manifest_availability,
    evaluate_manifest_readiness,
)
from core.models.loader import OpenAICompatibleTextLoader
from core.models.manifest import ModelManifest
from core.models.text_runtimes import build_openai_compatible_runtime

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = {"type": "object", "properties": {"text": {"type": "string"}}}


def _manifest(**overrides) -> ModelManifest:
    payload = json.loads(
        (ROOT / "models/manifests/text/local-endpoint.json").read_text(encoding="utf-8")
    )
    return ModelManifest.model_validate({**payload, **overrides})


def _answer(status: int, **kwargs) -> httpx.Response:
    return httpx.Response(status, request=httpx.Request("GET", "http://127.0.0.1"), **kwargs)


def _probe(monkeypatch, result, **overrides):
    def fake_get(url, **_kwargs):
        assert url == "http://127.0.0.1:11434/v1/models"
        if isinstance(result, Exception):
            raise result
        return result

    monkeypatch.setattr(httpx, "get", fake_get)
    return evaluate_manifest_availability(_manifest(**overrides))


def test_endpoint_is_configured_without_a_local_path() -> None:
    readiness = evaluate_manifest_readiness(_manifest())

    assert readiness.status == STATUS_CONFIGURED
    assert readiness.is_ready


def test_remote_endpoint_is_not_ready_or_contacted(monkeypatch) -> None:
    monkeypatch.delenv("ALLOW_REMOTE_TEXT_ENDPOINTS", raising=False)
    monkeypatch.setattr(httpx, "get", lambda *_a, **_k: pytest.fail("must not be contacted"))

    readiness = evaluate_manifest_availability(
        _manifest(remote_ref="https://user:secret@api.example.com/v1")
    )

    assert readiness.status == STATUS_INVALID_CONFIGURATION
    assert "secret" not in readiness.message


def test_credentials_in_the_url_are_not_shown() -> None:
    readiness = evaluate_manifest_readiness(
        _manifest(remote_ref="http://user:secret@127.0.0.1:11434/v1")
    )

    assert "http://127.0.0.1:11434" in readiness.message
    assert "secret" not in readiness.message


def test_stopped_endpoint_is_not_running(monkeypatch) -> None:
    readiness = _probe(monkeypatch, httpx.ConnectError("refused"))

    assert readiness.status == STATUS_NOT_RUNNING
    assert not readiness.is_ready


@pytest.mark.parametrize(
    "model_name, served", [("qwen3:14b", "qwen3:14b"), ("qwen3", "qwen3:latest")]
)
def test_served_model_is_ready(monkeypatch, model_name, served) -> None:
    readiness = _probe(
        monkeypatch,
        _answer(200, json={"data": [{"id": served}]}),
        default_params={"model_name": model_name},
    )

    assert readiness.status == STATUS_READY


@pytest.mark.parametrize("data", [[], [{"id": "other:7b"}]])
def test_missing_model_is_named(monkeypatch, data) -> None:
    readiness = _probe(monkeypatch, _answer(200, json={"data": data}))

    assert readiness.status == STATUS_MISSING_FILES
    assert "qwen3:14b" in readiness.message


@pytest.mark.parametrize(
    "response",
    [
        _answer(404, text="not found"),
        _answer(405),
        _answer(501),
        _answer(200, json={"data": None}),
        _answer(200, json=[]),
    ],
)
def test_server_without_a_model_list_counts_as_running(monkeypatch, response) -> None:
    assert _probe(monkeypatch, response).status == STATUS_READY


@pytest.mark.parametrize("status", [401, 403])
def test_refused_access_names_the_key_setting(monkeypatch, status) -> None:
    monkeypatch.setenv("LOCAL_TEXT_ENDPOINT_API_KEY", "wrong-key")
    readiness = _probe(monkeypatch, _answer(status, json={"error": "denied"}))

    assert readiness.status == STATUS_INVALID_CONFIGURATION
    assert not readiness.is_ready
    assert "LOCAL_TEXT_ENDPOINT_API_KEY" in readiness.message
    assert "wrong-key" not in readiness.message


# A failing server can still send a body that looks like a model list.
@pytest.mark.parametrize("status", [302, 429, 500, 503])
def test_failing_server_is_not_available(monkeypatch, status) -> None:
    readiness = _probe(monkeypatch, _answer(status, json={"data": [{"id": "qwen3:14b"}]}))

    assert readiness.status == STATUS_NOT_RUNNING
    assert not readiness.is_ready
    assert str(status) in readiness.message


def _record_posts(monkeypatch, *statuses: int) -> list[dict]:
    sent: list[dict] = []
    answers = iter(statuses)

    def fake_post(_url, *, json, **_kwargs):
        sent.append(json)
        return _answer(next(answers), json={"choices": [{"message": {"content": "{}"}}]})

    monkeypatch.setattr(httpx, "post", fake_post)
    return sent


def test_loader_sends_the_schema_and_reasoning_setting(monkeypatch) -> None:
    sent = _record_posts(monkeypatch, 200)
    runtime = OpenAICompatibleTextLoader().load(_manifest())

    assert runtime["supports_json_schema"] is True
    assert runtime["generate"]("prompt", json_schema=SCHEMA) == "{}"
    assert sent[0]["response_format"]["type"] == "json_schema"
    assert sent[0]["response_format"]["json_schema"]["schema"] == SCHEMA
    assert sent[0]["reasoning_effort"] == "none"


@pytest.mark.parametrize("status", [400, 422])
def test_unsupported_options_are_dropped_once(monkeypatch, status) -> None:
    sent = _record_posts(monkeypatch, status, 200)
    generate = build_openai_compatible_runtime(
        "http://127.0.0.1:8000/v1", model_name="m", reasoning_effort="none"
    )

    assert generate("prompt", json_schema=SCHEMA) == "{}"
    assert len(sent) == 2
    assert "response_format" not in sent[1]
    assert "reasoning_effort" not in sent[1]


@pytest.mark.parametrize("statuses, posts", [((400, 400), 2), ((500,), 1)])
def test_other_failures_are_raised(monkeypatch, statuses, posts) -> None:
    sent = _record_posts(monkeypatch, *statuses)
    generate = build_openai_compatible_runtime("http://127.0.0.1:8000/v1", model_name="m")

    with pytest.raises(httpx.HTTPStatusError):
        generate("prompt", json_schema=SCHEMA)
    assert len(sent) == posts
