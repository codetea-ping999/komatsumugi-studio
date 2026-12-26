"""Find and call a language model server running on this computer.

Strata, llama.cpp, Ollama and LM Studio all speak the OpenAI chat API on a fixed
loopback port, so the Studio can use whichever one is already running without
any configuration. The addresses come from this module and the environment only:
the API never accepts one from a request, so a caller cannot aim it elsewhere.
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
import os
import re
from typing import Any

import httpx

from core.models.text_runtimes import resolve_text_endpoint

ENDPOINT_ENV = "LOCAL_PROMPT_LLM_URL"
API_KEY_ENV = "LOCAL_TEXT_ENDPOINT_API_KEY"

_DEFAULT_SERVERS: tuple[tuple[str, str, str], ...] = (
    ("port-8080", "Strata / llama.cpp", "http://127.0.0.1:8080/v1"),
    ("ollama", "Ollama", "http://127.0.0.1:11434/v1"),
    ("lm-studio", "LM Studio", "http://127.0.0.1:1234/v1"),
)
_PROBE_TIMEOUT_SECONDS = 1.5
_CALL_TIMEOUT_SECONDS = 180.0
# These servers also list models that cannot chat.
_NOT_CHAT_RE = re.compile(r"embed|rerank|whisper|bge-|clip", re.IGNORECASE)
_THINKING_RE = re.compile(r"<think>.*?</think>", re.DOTALL | re.IGNORECASE)


_PARAMETERS_RE = re.compile(r"(?<![\w.])e?(\d+(?:\.\d+)?)b(?![a-z])", re.IGNORECASE)


def _suitability(model: str) -> tuple[int, float]:
    """Order models so the first is a sensible default for a short translation.

    Taking whatever a server lists first can load a 35B model next to an image
    model and exhaust the memory. Names usually carry the parameter count.
    """

    match = _PARAMETERS_RE.search(model)
    size = float(match.group(1)) if match else None
    if "code" in model.lower():
        return (3, size or 0.0)
    if size is None:
        return (1, 0.0)
    if 4 <= size <= 15:
        return (0, -size)
    # Tiny models translate Japanese poorly but at least fit; huge ones come last.
    return (1, 0.0) if size < 4 else (2, size)


class LocalLlmError(RuntimeError):
    """The local language model server could not answer."""


@dataclass(frozen=True)
class LocalLlmServer:
    id: str
    name: str
    base_url: str
    models: tuple[str, ...] = ()


def _candidates() -> list[LocalLlmServer]:
    configured = os.getenv(ENDPOINT_ENV, "").strip()
    if configured:
        # An explicit address replaces the guesses.
        return [LocalLlmServer("configured", ENDPOINT_ENV, resolve_text_endpoint(configured))]
    return [LocalLlmServer(*server) for server in _DEFAULT_SERVERS]


def _headers(server: LocalLlmServer) -> dict[str, str]:
    # The key belongs to the server the operator configured, not to whichever
    # program happens to hold one of the well-known ports.
    key = os.getenv(API_KEY_ENV, "") if server.id == "configured" else ""
    return {"Authorization": f"Bearer {key}"} if key else {}


def _client(timeout: float) -> httpx.Client:
    # trust_env=False: a proxy from the environment must not see local prompts.
    return httpx.Client(timeout=timeout, trust_env=False)


def _probe(server: LocalLlmServer) -> LocalLlmServer | None:
    try:
        with _client(_PROBE_TIMEOUT_SECONDS) as client:
            response = client.get(f"{server.base_url}/models", headers=_headers(server))
        response.raise_for_status()
        entries = response.json()["data"]
        names = [str(entry["id"]) for entry in entries]
        models = tuple(
            sorted((name for name in names if not _NOT_CHAT_RE.search(name)), key=_suitability)
        )
    except (httpx.HTTPError, ValueError, KeyError, TypeError):
        # Port 8080 in particular is often held by something that is not an LLM.
        return None
    if not models:
        return None
    return LocalLlmServer(server.id, server.name, server.base_url, models)


def find_servers() -> list[LocalLlmServer]:
    """Return the running servers that have a chat model, in preference order."""

    candidates = _candidates()
    with ThreadPoolExecutor(max_workers=len(candidates)) as pool:
        return [found for found in pool.map(_probe, candidates) if found is not None]


def chat(server_id: str, model: str, system: str, prompt: str) -> str:
    """Ask one server for a JSON answer and return the text without its reasoning."""

    server = next((item for item in _candidates() if item.id == server_id), None)
    if server is None:
        raise LocalLlmError(f"Unknown local language model server: {server_id!r}")

    payload: dict[str, Any] = {
        "model": model,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": prompt},
        ],
        "temperature": 0.2,
        "max_tokens": 1500,
        "stream": False,
    }
    # Reasoning only slows this task down. The servers spell the switch
    # differently, and some reject fields they do not know, hence the retry.
    extras: dict[str, Any] = {
        "response_format": {"type": "json_object"},
        "reasoning_effort": "none",
        "chat_template_kwargs": {"enable_thinking": False},
    }
    url = f"{server.base_url}/chat/completions"
    try:
        with _client(_CALL_TIMEOUT_SECONDS) as client:
            response = client.post(url, json={**payload, **extras}, headers=_headers(server))
            if response.status_code in {400, 422}:
                response = client.post(url, json=payload, headers=_headers(server))
        response.raise_for_status()
        content = response.json()["choices"][0]["message"]["content"]
    except httpx.TimeoutException as exc:
        raise LocalLlmError(f"{server.name} took too long to answer.") from exc
    except httpx.HTTPStatusError as exc:
        raise LocalLlmError(
            f"{server.name} answered with an error ({exc.response.status_code})."
        ) from exc
    except httpx.HTTPError as exc:
        raise LocalLlmError(f"{server.name} could not be reached.") from exc
    except (ValueError, KeyError, IndexError, TypeError) as exc:
        raise LocalLlmError(f"{server.name} sent an answer the Studio cannot read.") from exc
    return _THINKING_RE.sub("", str(content or "")).strip()


__all__ = [
    "API_KEY_ENV",
    "ENDPOINT_ENV",
    "LocalLlmError",
    "LocalLlmServer",
    "chat",
    "find_servers",
]
