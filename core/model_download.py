"""Download a model the user agreed to, then place it like a folder they chose.

The Setup screen offers this only for manifests with a ``download`` block: a
pinned commit of a Hugging Face repository, the files to take from it and the
licence the user accepts. The files land in a hidden folder next to the model
directory and then go through :func:`core.model_install.install_from_local_folder`,
so a download is checked and swapped in exactly like a hand-placed folder and a
failure leaves the previous files untouched.

The transfer runs in a child process so that "Cancel" can stop it at once,
even in the middle of a multi-gigabyte file; progress is the size of the
download folder, which also counts Hugging Face's partial ``.incomplete`` files.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import threading
import time
import uuid
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any, Protocol

from core.model_install import (
    BeforeSwapHook,
    DestinationNotEmptyError,
    InstallNotSupportedError,
    InstallResult,
    InsufficientSpaceError,
    ModelInstallError,
    install_destination,
    install_from_local_folder,
    is_abandoned,
    occupied_entries,
    write_owner,
)
from core.model_readiness import runs_on_this_machine, supports_local_install
from core.models.manifest import DOWNLOAD_BLOCKED_PATTERNS, ModelDownloadSpec, ModelManifest

#: Hidden folder next to the model directory: ``models/image/.ssd-1b.download-ab12cd34``.
DOWNLOAD_MARKER = ".download-"
#: Free space kept back on top of the download and its placed copy.
SPACE_MARGIN_BYTES = 1024**3
_POLL_SECONDS = 0.5
_TERMINATE_GRACE_SECONDS = 5.0
_SHUTDOWN_TIMEOUT_SECONDS = 10.0
_KEEP_FINISHED_JOBS = 20

STATUS_PREPARING = "preparing"
STATUS_DOWNLOADING = "downloading"
STATUS_PLACING = "placing"
STATUS_DONE = "done"
STATUS_FAILED = "failed"
STATUS_CANCELLED = "cancelled"
ACTIVE_STATUSES = frozenset({STATUS_PREPARING, STATUS_DOWNLOADING, STATUS_PLACING})


class ModelDownloadError(ModelInstallError):
    status_code = 400
    code = "download_failed"


class DownloadNotOfferedError(ModelDownloadError):
    status_code = 400
    code = "download_not_offered"


class LicenseNotAcceptedError(ModelDownloadError):
    status_code = 400
    code = "license_not_accepted"


class DownloadBusyError(ModelDownloadError):
    status_code = 409
    code = "download_busy"


class LoginRequiredError(ModelDownloadError):
    status_code = 401
    code = "login_required"


class DownloadNotFoundError(ModelDownloadError):
    status_code = 404
    code = "download_not_found"


@dataclass(frozen=True)
class DownloadJob:
    id: str
    model_id: str
    media_type: str
    display_name: str
    status: str
    total_bytes: int
    downloaded_bytes: int = 0
    message: str = ""
    error_code: str | None = None
    destination: str | None = None
    is_available: bool = False
    restart_required: bool = False
    started_at: float = field(default_factory=time.time)
    finished_at: float | None = None

    @property
    def is_active(self) -> bool:
        return self.status in ACTIVE_STATUSES


class DownloadProcess(Protocol):
    @property
    def returncode(self) -> int | None: ...

    def poll(self) -> int | None: ...

    def terminate(self) -> None: ...

    def kill(self) -> None: ...

    def wait(self, timeout: float | None = None) -> int: ...

    def error_output(self) -> str: ...


Planner = Callable[[ModelDownloadSpec], int]
Spawner = Callable[[ModelDownloadSpec, Path], DownloadProcess]
FreeSpace = Callable[[Path], int]


def offered_download(manifest: ModelManifest) -> ModelDownloadSpec | None:
    """The manifest's download spec when its files can also be checked and placed."""

    if manifest.download is None or not supports_local_install(manifest.runtime):
        return None
    if install_destination(manifest.runtime, manifest.local_path, manifest.default_params) is None:
        return None
    if not runs_on_this_machine(manifest.default_params):
        return None
    return manifest.download


def plan_download(spec: ModelDownloadSpec) -> int:
    """Exact size of the selected files at the pinned commit.

    Raises :class:`LoginRequiredError` for a gated repository the user has not
    unlocked, so that is reported before anything is written to disk.
    """

    from huggingface_hub import HfApi
    from huggingface_hub.errors import GatedRepoError, RepositoryNotFoundError
    from huggingface_hub.utils import filter_repo_objects

    try:
        info = HfApi().model_info(spec.repo_id, revision=spec.revision, files_metadata=True)
    except GatedRepoError as exc:
        raise LoginRequiredError(_login_message(spec)) from exc
    except RepositoryNotFoundError as exc:
        raise ModelDownloadError(
            f"{spec.repo_id} at {spec.revision[:12]} could not be found on Hugging Face."
        ) from exc
    except OSError as exc:
        raise ModelDownloadError(f"Hugging Face could not be reached: {exc}") from exc
    selected = list(
        filter_repo_objects(
            info.siblings or [],
            allow_patterns=spec.allow_patterns,
            ignore_patterns=list(DOWNLOAD_BLOCKED_PATTERNS),
            key=lambda sibling: sibling.rfilename,
        )
    )
    if not selected:
        raise ModelDownloadError(f"No files in {spec.repo_id} match the manifest's download list.")
    return sum(sibling.size or 0 for sibling in selected) or spec.approx_size_bytes


class _SubprocessDownload:
    def __init__(self, process: subprocess.Popen[bytes], log_path: Path) -> None:
        self._process = process
        self._log_path = log_path

    @property
    def returncode(self) -> int | None:
        return self._process.returncode

    def poll(self) -> int | None:
        return self._process.poll()

    def terminate(self) -> None:
        self._process.terminate()

    def kill(self) -> None:
        self._process.kill()

    def wait(self, timeout: float | None = None) -> int:
        return self._process.wait(timeout=timeout)

    def error_output(self) -> str:
        try:
            return self._log_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return ""


def spawn_download(spec: ModelDownloadSpec, target: Path) -> DownloadProcess:
    """Start ``python -m core.model_download`` for ``spec`` into ``target``."""

    log_path = target / ".download-log"
    payload = json.dumps(
        {
            "repo_id": spec.repo_id,
            "revision": spec.revision,
            "allow_patterns": spec.allow_patterns,
            "local_dir": str(target),
        }
    )
    env = dict(
        os.environ,
        HF_HUB_DISABLE_PROGRESS_BARS="1",
        HF_HUB_DISABLE_TELEMETRY="1",
        # Xet writes a file only in large late bursts, so progress (the folder's
        # size) would look stuck for minutes. Plain HTTP grows the file steadily.
        HF_HUB_DISABLE_XET="1",
    )
    repo_root = Path(__file__).resolve().parent.parent
    with log_path.open("wb") as log:
        process = subprocess.Popen(  # noqa: S603 - fixed argv, no shell
            [sys.executable, "-m", "core.model_download", payload],
            cwd=repo_root,
            env=env,
            # Never written to: the child exits when this pipe closes, which the
            # OS does even if this process is killed.
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=log,
        )
    return _SubprocessDownload(process, log_path)


def _free_space(path: Path) -> int:
    probe = path
    while not probe.exists() and probe != probe.parent:
        probe = probe.parent
    return shutil.disk_usage(probe).free


def folder_size(path: Path) -> int:
    total = 0
    for root, _dirs, files in os.walk(path):
        for name in files:
            try:
                total += (Path(root) / name).stat().st_size
            except OSError:
                continue
    return total


def login_command() -> str:
    """The sign-in command for this install; ``hf`` is in the venv, not on PATH."""

    executable = Path(sys.executable).parent / ("hf.exe" if os.name == "nt" else "hf")
    if not executable.is_file():
        return "hf auth login"
    path = str(executable)
    if " " not in path:
        return f"{path} auth login"
    # PowerShell, the default Windows terminal, only runs a quoted path after "&".
    return f'& "{path}" auth login' if os.name == "nt" else f'"{path}" auth login'


def _login_message(spec: ModelDownloadSpec) -> str:
    return (
        f"{spec.repo_id} needs you to accept its licence on Hugging Face and sign in first. "
        f"Open {spec.page_url}, accept the terms, run `{login_command()}` on this computer, "
        "then press Download again."
    )


def _failure_from_output(spec: ModelDownloadSpec, output: str) -> ModelDownloadError:
    if "GatedRepoError" in output or " 401 " in output or " 403 " in output:
        return LoginRequiredError(_login_message(spec))
    lines = [line for line in output.strip().splitlines() if line.strip()]
    tail = lines[-1] if lines else "the download process stopped"
    return ModelDownloadError(f"Downloading {spec.repo_id} failed ({tail}).")


def remove_stale_downloads(
    destinations: Iterable[Path],
    *,
    now: float | None = None,
) -> None:
    """Delete download folders left behind by an API that was killed mid-download.

    A folder another running API is still downloading into is kept.
    """

    for destination in destinations:
        parent = destination.parent
        if not parent.is_dir():
            continue
        for entry in parent.glob(f".{destination.name}{DOWNLOAD_MARKER}*"):
            if is_abandoned(entry, now=now):
                shutil.rmtree(entry, ignore_errors=True)


class ModelDownloadManager:
    """Runs one download at a time and remembers recent ones for the UI to poll."""

    def __init__(
        self,
        *,
        planner: Planner = plan_download,
        spawner: Spawner = spawn_download,
        free_space: FreeSpace = _free_space,
        installer: Callable[..., InstallResult] = install_from_local_folder,
        poll_seconds: float = _POLL_SECONDS,
    ) -> None:
        self._planner = planner
        self._spawner = spawner
        self._free_space = free_space
        self._installer = installer
        self._poll_seconds = poll_seconds
        self._lock = threading.Lock()
        self._jobs: dict[str, DownloadJob] = {}
        self._cancel: dict[str, threading.Event] = {}
        self._threads: dict[str, threading.Thread] = {}

    # -- queries ---------------------------------------------------------------

    def get(self, job_id: str) -> DownloadJob:
        with self._lock:
            job = self._jobs.get(job_id)
        if job is None:
            raise DownloadNotFoundError("That download is not known to this API.")
        return job

    def active(self) -> DownloadJob | None:
        with self._lock:
            return next((job for job in self._jobs.values() if job.is_active), None)

    def recent(self) -> list[DownloadJob]:
        with self._lock:
            return sorted(self._jobs.values(), key=lambda job: job.started_at, reverse=True)

    # -- commands --------------------------------------------------------------

    def start(
        self,
        manifest: ModelManifest,
        *,
        accepted_license: str,
        replace: bool = False,
        before_swap: BeforeSwapHook | None = None,
        after_install: Callable[[], bool] | None = None,
    ) -> DownloadJob:
        """Begin downloading ``manifest``'s files; returns at once with the job."""

        spec = offered_download(manifest)
        if spec is None:
            raise DownloadNotOfferedError(
                "This model has no download source. Place its files from a folder instead."
            )
        if accepted_license.strip() != spec.license_name:
            raise LicenseNotAcceptedError(
                f"Accept the {spec.license_name} licence before downloading this model."
            )
        destination = install_destination(
            manifest.runtime, manifest.local_path, manifest.default_params
        )
        if destination is None:  # offered_download already checked this
            raise InstallNotSupportedError("This model has no local install location.")

        # Asked before the transfer: finding this out only when placing the files
        # would throw away gigabytes and make the user download them twice.
        if not replace and occupied_entries(destination):
            raise DestinationNotEmptyError(
                f"The install location already has files: {destination}. "
                "Confirm to move them aside and download the model."
            )

        job = DownloadJob(
            id=uuid.uuid4().hex[:12],
            model_id=manifest.public_model_id,
            media_type=manifest.media_type,
            display_name=manifest.display_name,
            status=STATUS_PREPARING,
            total_bytes=spec.approx_size_bytes,
            destination=str(destination),
            message="Checking the download source.",
        )
        cancel = threading.Event()
        with self._lock:
            if any(existing.is_active for existing in self._jobs.values()):
                raise DownloadBusyError(
                    "Another model is downloading. Wait for it to finish or cancel it first."
                )
            self._jobs[job.id] = job
            self._cancel[job.id] = cancel
            self._forget_old_jobs()
        thread = threading.Thread(
            target=self._run,
            args=(job.id, manifest, spec, destination, replace, before_swap, after_install),
            daemon=True,
            name=f"model-download-{job.id}",
        )
        with self._lock:
            self._threads[job.id] = thread
        thread.start()
        return job

    def cancel(self, job_id: str) -> DownloadJob:
        job = self.get(job_id)
        if job.is_active:
            self._cancel[job_id].set()
        return self.get(job_id)

    def wait(self, job_id: str, timeout: float | None = None) -> DownloadJob:
        """Block until the job finishes (tests)."""

        with self._lock:
            thread = self._threads.get(job_id)
        if thread is not None:
            thread.join(timeout)
        return self.get(job_id)

    def shutdown(self, timeout: float = _SHUTDOWN_TIMEOUT_SECONDS) -> None:
        """Stop a running download and delete its folder before the API exits.

        Placing the files cannot be interrupted, so after ``timeout`` the rest is
        left to the cleanup at the next start.
        """

        job = self.active()
        if job is not None:
            self.cancel(job.id)
            self.wait(job.id, timeout)

    # -- worker ----------------------------------------------------------------

    def _update(self, job_id: str, **changes: Any) -> DownloadJob:
        with self._lock:
            job = replace(self._jobs[job_id], **changes)
            self._jobs[job_id] = job
            return job

    def _finish(self, job_id: str, status: str, message: str, **changes: Any) -> None:
        self._update(job_id, status=status, message=message, finished_at=time.time(), **changes)

    def _forget_old_jobs(self) -> None:
        finished = sorted(
            (job for job in self._jobs.values() if not job.is_active),
            key=lambda job: job.started_at,
        )
        for job in finished[: max(0, len(finished) - _KEEP_FINISHED_JOBS)]:
            self._jobs.pop(job.id, None)
            self._cancel.pop(job.id, None)
            self._threads.pop(job.id, None)

    def _run(
        self,
        job_id: str,
        manifest: ModelManifest,
        spec: ModelDownloadSpec,
        destination: Path,
        replace_existing: bool,
        before_swap: BeforeSwapHook | None,
        after_install: Callable[[], bool] | None,
    ) -> None:
        cancel = self._cancel[job_id]
        target = destination.parent / f".{destination.name}{DOWNLOAD_MARKER}{job_id}"
        try:
            total = self._planner(spec)
            self._update(job_id, total_bytes=total)
            # The download and the placed copy coexist until the copy is verified.
            needed = total * 2 + SPACE_MARGIN_BYTES
            free = self._free_space(destination.parent)
            if free < needed:
                raise InsufficientSpaceError(
                    f"Not enough free disk space: about {_gib(needed)} GiB is needed "
                    f"and {_gib(free)} GiB is free."
                )
            if cancel.is_set():
                self._finish(job_id, STATUS_CANCELLED, "The download was cancelled.")
                return
            target.mkdir(parents=True, exist_ok=False)
            write_owner(target)
            self._update(job_id, status=STATUS_DOWNLOADING, message="Downloading.")
            process = self._spawner(spec, target)
            while process.poll() is None:
                if cancel.is_set():
                    _stop(process)
                    self._finish(job_id, STATUS_CANCELLED, "The download was cancelled.")
                    return
                self._update(job_id, downloaded_bytes=min(folder_size(target), total))
                cancel.wait(self._poll_seconds)
            if process.returncode != 0:
                raise _failure_from_output(spec, process.error_output())
            if cancel.is_set():
                self._finish(job_id, STATUS_CANCELLED, "The download was cancelled.")
                return

            self._update(
                job_id,
                status=STATUS_PLACING,
                downloaded_bytes=total,
                message="Checking and placing the files.",
            )
            result = self._installer(
                source_path=str(target),
                runtime=manifest.runtime,
                local_path=manifest.local_path,
                remote_ref=manifest.remote_ref,
                default_params=manifest.default_params,
                manifest_id=manifest.id,
                replace=replace_existing,
                before_swap=before_swap,
            )
            restart_required = bool(after_install()) if after_install is not None else False
            self._finish(
                job_id,
                STATUS_DONE,
                result.readiness.message,
                destination=str(result.destination),
                is_available=result.readiness.is_ready,
                restart_required=restart_required,
            )
        except ModelInstallError as exc:
            self._finish(job_id, STATUS_FAILED, str(exc), error_code=exc.code)
        except Exception as exc:  # noqa: BLE001 - reported to the UI, never raised
            self._finish(
                job_id,
                STATUS_FAILED,
                f"The download failed: {exc}",
                error_code="download_failed",
            )
        finally:
            shutil.rmtree(target, ignore_errors=True)


def _stop(process: DownloadProcess) -> None:
    process.terminate()
    try:
        process.wait(timeout=_TERMINATE_GRACE_SECONDS)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


def _gib(value: int) -> str:
    return f"{value / 1024**3:.1f}"


def _exit_when_parent_dies() -> None:
    """End this child process once the API holding the other end of stdin is gone."""

    def watch() -> None:
        # Read the descriptor directly. A thread blocked in sys.stdin holds its
        # buffer lock, and Python aborts at exit when it cannot take that lock,
        # so a finished download would be reported as failed.
        while os.read(0, 1024):
            pass
        os._exit(1)

    threading.Thread(target=watch, daemon=True, name="parent-watch").start()


def _worker(argv: Sequence[str]) -> int:
    """Child-process entry point: fetch the pinned files into ``local_dir``."""

    from huggingface_hub import snapshot_download

    payload = json.loads(argv[0])
    snapshot_download(
        repo_id=payload["repo_id"],
        revision=payload["revision"],
        allow_patterns=payload["allow_patterns"],
        ignore_patterns=list(DOWNLOAD_BLOCKED_PATTERNS),
        local_dir=payload["local_dir"],
    )
    return 0


__all__ = [
    "DOWNLOAD_MARKER",
    "DownloadBusyError",
    "DownloadJob",
    "DownloadNotFoundError",
    "DownloadNotOfferedError",
    "LicenseNotAcceptedError",
    "LoginRequiredError",
    "ModelDownloadError",
    "ModelDownloadManager",
    "login_command",
    "offered_download",
    "plan_download",
    "remove_stale_downloads",
    "spawn_download",
]


if __name__ == "__main__":
    _exit_when_parent_dies()
    raise SystemExit(_worker(sys.argv[1:]))
