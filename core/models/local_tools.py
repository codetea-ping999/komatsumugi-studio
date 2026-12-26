"""Client for 3D tools that run in their own environment on this computer.

Image-to-3D, texturing, rigging and motion models each need their own Python,
CUDA build and licence terms, so the Studio never imports them. A small bridge
process next to the model speaks this contract instead (see
``docs/local-tool-bridge.md``):

``GET /health``                 -> ``{"status": "ok", "tasks": ["image-to-3d"]}``
``POST /v1/jobs`` (multipart)   -> ``{"id": "..."}``
``GET /v1/jobs/{id}``           -> ``{"status": "running", "progress": 0.4}``
``GET /v1/jobs/{id}/result``    -> the GLB bytes
``DELETE /v1/jobs/{id}``        -> stop and forget the job

Only loopback addresses are accepted, with no opt-out: the input is the user's
own artwork, and it must not leave the machine.
"""

from __future__ import annotations

from collections.abc import Callable
import json
import math
from pathlib import Path
import re
import time
from typing import Any
from urllib.parse import urlparse

LOCAL_TOOL_RUNTIME = "local_tool_http"
#: What each task reads. Every task returns one GLB.
LOCAL_TOOL_TASKS: dict[str, str] = {
    "image-to-3d": "image",
    "texture-3d": "3d",
    "rig-3d": "3d",
    "animate-3d": "3d",
}
MAX_RESULT_BYTES = 512 * 1024 * 1024
_LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
_JOB_ID = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
_REQUEST_TIMEOUT_SECONDS = 30.0
_UPLOAD_TIMEOUT_SECONDS = 120.0


class LocalToolError(RuntimeError):
    """The bridge is not running, broke the contract, or reported a failure."""


def resolve_local_tool_endpoint(base_url: str) -> str:
    """Validate a bridge address and return it without a trailing slash."""

    normalized = base_url.strip().rstrip("/")
    parsed = urlparse(normalized)
    if parsed.scheme != "http":
        raise ValueError(f"Local tool endpoint must use http: {base_url!r}")
    if parsed.username is not None or parsed.password is not None:
        raise ValueError("Local tool endpoint must not include userinfo.")
    if parsed.path or parsed.query or parsed.fragment or "?" in normalized or "#" in normalized:
        raise ValueError("Local tool endpoint must be only a host and port.")
    try:
        parsed.port
    except ValueError as exc:
        raise ValueError(f"Local tool endpoint has an invalid port: {base_url!r}") from exc
    if (parsed.hostname or "").lower() not in _LOOPBACK_HOSTS:
        raise ValueError("Local tool endpoint must be on this computer (127.0.0.1).")
    return normalized


def probe_local_tool(base_url: str, task_type: str, *, timeout_seconds: float) -> str | None:
    """Return why the bridge cannot run ``task_type`` right now, or None if it can."""

    import httpx

    try:
        response = httpx.get(f"{base_url}/health", timeout=timeout_seconds, trust_env=False)
        response.raise_for_status()
        payload = response.json()
    except (httpx.HTTPError, httpx.InvalidURL, ValueError):
        return f"The local tool is not running at {base_url}. Start it, then check again."
    tasks = payload.get("tasks") if isinstance(payload, dict) else None
    if not isinstance(tasks, list) or task_type not in tasks:
        return f"The program at {base_url} does not offer {task_type}."
    return None


class LocalToolClient:
    """Run one task on a bridge and save the GLB it returns."""

    def __init__(
        self,
        base_url: str,
        *,
        timeout_seconds: float = 1800.0,
        poll_seconds: float = 1.0,
    ) -> None:
        if not math.isfinite(timeout_seconds) or timeout_seconds <= 0:
            raise ValueError("timeout_seconds must be a positive number.")
        self.base_url = resolve_local_tool_endpoint(base_url)
        self.timeout_seconds = timeout_seconds
        self.poll_seconds = poll_seconds

    def run(
        self,
        task_type: str,
        source: Path,
        destination: Path,
        *,
        prompt: str = "",
        seed: int | None = None,
        params: dict[str, Any] | None = None,
        on_progress: Callable[[float], None] | None = None,
        checkpoint: Callable[[], None] | None = None,
    ) -> None:
        """``checkpoint`` may raise to stop; the bridge is then told to stop too."""

        import httpx

        request = json.dumps(
            {"task": task_type, "prompt": prompt, "seed": seed, "params": params or {}}
        )
        with httpx.Client(
            base_url=self.base_url,
            timeout=_REQUEST_TIMEOUT_SECONDS,
            trust_env=False,
            follow_redirects=False,
        ) as client:
            with source.open("rb") as handle:
                created = self._json(
                    client,
                    "POST",
                    "/v1/jobs",
                    data={"request": request},
                    # The library's own file name says nothing the tool needs.
                    files={"input": (f"input{source.suffix.lower()}", handle)},
                    timeout=_UPLOAD_TIMEOUT_SECONDS,
                )
            job_id = created.get("id")
            if not isinstance(job_id, str) or not _JOB_ID.match(job_id):
                raise LocalToolError("The local tool did not return a usable job id.")
            try:
                self._wait(client, job_id, on_progress, checkpoint)
                self._save_result(client, job_id, destination, checkpoint)
            finally:
                try:
                    client.delete(f"/v1/jobs/{job_id}")
                except httpx.HTTPError:
                    pass  # The outcome above matters more than the clean-up.

    def _json(self, client: Any, method: str, path: str, **kwargs: Any) -> dict[str, Any]:
        import httpx

        try:
            response = client.request(method, path, **kwargs)
        except httpx.HTTPError as exc:
            raise LocalToolError(
                f"The local tool at {self.base_url} stopped answering. Check that it is running."
            ) from exc
        try:
            payload = response.json()
        except ValueError:
            payload = None
        if not response.is_success:
            detail = payload.get("error") if isinstance(payload, dict) else None
            raise LocalToolError(
                f"The local tool refused the request ({response.status_code})"
                + (f": {str(detail)[:500]}" if detail else ".")
            )
        if not isinstance(payload, dict):
            raise LocalToolError("The local tool sent an answer that is not a JSON object.")
        return payload

    def _wait(
        self,
        client: Any,
        job_id: str,
        on_progress: Callable[[float], None] | None,
        checkpoint: Callable[[], None] | None,
    ) -> None:
        deadline = time.monotonic() + self.timeout_seconds
        while True:
            if checkpoint is not None:
                checkpoint()
            state = self._json(client, "GET", f"/v1/jobs/{job_id}")
            status = state.get("status")
            if status == "succeeded":
                return
            if status == "failed":
                raise LocalToolError(
                    f"The local tool failed: {str(state.get('error') or 'no reason given')[:500]}"
                )
            if status not in {"queued", "running"}:
                raise LocalToolError(f"The local tool reported an unknown status: {status!r}")
            progress = state.get("progress")
            if (
                on_progress is not None
                and isinstance(progress, (int, float))
                and math.isfinite(progress)
            ):
                on_progress(max(0.0, min(1.0, float(progress))))
            if time.monotonic() > deadline:
                raise LocalToolError(
                    f"The local tool did not finish within {self.timeout_seconds:g} seconds."
                )
            time.sleep(self.poll_seconds)

    def _save_result(
        self,
        client: Any,
        job_id: str,
        destination: Path,
        checkpoint: Callable[[], None] | None,
    ) -> None:
        import httpx

        size = 0
        try:
            with client.stream("GET", f"/v1/jobs/{job_id}/result") as response:
                if response.status_code != 200:
                    raise LocalToolError(
                        f"The local tool finished but gave no file ({response.status_code})."
                    )
                with destination.open("wb") as handle:
                    for chunk in response.iter_bytes():
                        if checkpoint is not None:
                            checkpoint()
                        size += len(chunk)
                        if size > MAX_RESULT_BYTES:
                            raise LocalToolError("The local tool returned a file that is too big.")
                        handle.write(chunk)
        except httpx.HTTPError as exc:
            raise LocalToolError("The result could not be read from the local tool.") from exc


__all__ = [
    "LOCAL_TOOL_RUNTIME",
    "LOCAL_TOOL_TASKS",
    "LocalToolClient",
    "LocalToolError",
    "probe_local_tool",
    "resolve_local_tool_endpoint",
]
