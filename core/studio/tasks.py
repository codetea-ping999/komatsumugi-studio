"""Runs one long folder operation at a time and reports how far it is."""

from __future__ import annotations

import logging
import threading
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from typing import Any

from core.model_install import ModelInstallError
from core.studio.layout import StudioManageError

logger = logging.getLogger(__name__)

Progress = Callable[[str, int, int], None]
Work = Callable[[Progress, Callable[[], bool]], dict[str, Any]]


@dataclass(frozen=True)
class StudioTask:
    id: str
    kind: str
    status: str = "running"  # running, done, failed or cancelled
    step: str = "preparing"
    done: int = 0
    total: int = 0
    error_code: str | None = None
    message: str = ""
    result: dict[str, Any] = field(default_factory=dict)


class StudioTaskRunner:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._task: StudioTask | None = None
        self._cancel = threading.Event()
        self._thread: threading.Thread | None = None

    def current(self) -> StudioTask | None:
        """The running task, or the last one that ended."""

        with self._lock:
            return self._task

    def start(self, kind: str, work: Work) -> StudioTask:
        with self._lock:
            if self._task is not None and self._task.status == "running":
                raise StudioManageError(
                    "busy", "Another copy is already running.", status_code=409
                )
            self._cancel = threading.Event()
            self._task = task = StudioTask(id=f"task_{uuid.uuid4().hex[:12]}", kind=kind)
            self._thread = threading.Thread(
                target=self._run,
                args=(work, self._cancel),
                name="creative-ai-studio-transfer",
                daemon=True,
            )
            self._thread.start()
        return task

    def cancel(self) -> StudioTask | None:
        self._cancel.set()
        return self.current()

    def wait(self, timeout: float | None = None) -> StudioTask | None:
        if self._thread is not None:
            self._thread.join(timeout)
        return self.current()

    def shutdown(self, timeout: float = 10.0) -> None:
        self._cancel.set()
        self.wait(timeout)

    def _update(self, **changes: Any) -> None:
        with self._lock:
            assert self._task is not None
            self._task = replace(self._task, **changes)

    def _run(self, work: Work, cancel: threading.Event) -> None:
        def report(step: str, done: int, total: int) -> None:
            self._update(step=step, done=done, total=total)

        try:
            result = work(report, cancel.is_set)
        except StudioManageError as exc:
            status = "cancelled" if exc.code == "cancelled" else "failed"
            self._update(status=status, error_code=exc.code, message=str(exc))
        except (OSError, ModelInstallError) as exc:
            logger.exception("Studio transfer failed")
            self._update(status="failed", error_code="copy_failed", message=str(exc))
        except Exception as exc:  # the thread must always leave a final status
            logger.exception("Studio transfer failed")
            self._update(status="failed", error_code="unexpected", message=str(exc))
        else:
            self._update(status="done", result=result)


__all__ = ["StudioTask", "StudioTaskRunner"]
