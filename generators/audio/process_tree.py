"""Start a child so that every process it starts can be stopped with it.

A side runtime starts its own GPU workers. They can outlive it, for example when
it crashes, so killing by parent id is not enough: the parent may already be gone.
"""

from __future__ import annotations

from collections.abc import Callable
import logging
import os
import signal
import subprocess
import sys
import time
from typing import Any

logger = logging.getLogger(__name__)

#: How long to wait for killed processes to be gone and their GPU memory returned.
_EXIT_SECONDS = 10.0
_POLL_SECONDS = 0.02

if sys.platform == "win32":
    import ctypes
    from ctypes import wintypes

    _CREATE_SUSPENDED = 0x00000004
    _BASIC_ACCOUNTING = 1

    class _Accounting(ctypes.Structure):
        _fields_ = [
            ("times", ctypes.c_int64 * 4),
            ("page_faults", wintypes.DWORD),
            ("total_processes", wintypes.DWORD),
            ("active_processes", wintypes.DWORD),
            ("terminated_processes", wintypes.DWORD),
        ]

    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _kernel32.CreateJobObjectW.argtypes = [wintypes.LPVOID, wintypes.LPCWSTR]
    _kernel32.CreateJobObjectW.restype = wintypes.HANDLE
    _kernel32.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    _kernel32.TerminateJobObject.argtypes = [wintypes.HANDLE, wintypes.UINT]
    _kernel32.QueryInformationJobObject.argtypes = [
        wintypes.HANDLE,
        ctypes.c_int,
        wintypes.LPVOID,
        wintypes.DWORD,
        wintypes.LPVOID,
    ]
    _kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    _ntdll = ctypes.WinDLL("ntdll")
    _ntdll.NtResumeProcess.argtypes = [wintypes.HANDLE]

    class ProcessTree:
        """A child in its own job object, which its descendants join."""

        def __init__(self, command: list[str], **options: Any) -> None:
            self._job = _kernel32.CreateJobObjectW(None, None)
            if not self._job:
                raise ctypes.WinError(ctypes.get_last_error())
            try:
                # Suspended, so it cannot start a worker before it is in the job.
                self.process = subprocess.Popen(
                    command, creationflags=_CREATE_SUSPENDED, **options
                )
                try:
                    handle = int(self.process._handle)  # type: ignore[attr-defined]
                    if not _kernel32.AssignProcessToJobObject(self._job, handle):
                        raise ctypes.WinError(ctypes.get_last_error())
                    if _ntdll.NtResumeProcess(handle) != 0:
                        raise OSError("Could not resume the child process.")
                except BaseException:
                    self.process.kill()
                    self.process.wait()
                    raise
            except BaseException:
                _kernel32.CloseHandle(self._job)
                raise

        def stop(self) -> None:
            """Kill whatever still runs and wait until it is gone. Call once."""

            try:
                _kernel32.TerminateJobObject(self._job, 1)
                self.process.wait()
                _wait_until_gone(self._has_members)
            finally:
                _kernel32.CloseHandle(self._job)

        def _has_members(self) -> bool:
            info = _Accounting()
            known = _kernel32.QueryInformationJobObject(
                self._job, _BASIC_ACCOUNTING, ctypes.byref(info), ctypes.sizeof(info), None
            )
            return not known or info.active_processes > 0

else:

    class ProcessTree:
        """A child that leads its own process group, which its descendants join."""

        def __init__(self, command: list[str], **options: Any) -> None:
            self.process = subprocess.Popen(command, start_new_session=True, **options)

        def stop(self) -> None:
            """Kill whatever still runs and wait until it is gone. Call once."""

            self._signal(signal.SIGKILL)
            self.process.wait()
            _wait_until_gone(lambda: self._signal(0))

        def _signal(self, number: int) -> bool:
            """Signal the group; ``False`` when nothing is left to signal."""

            try:
                os.killpg(self.process.pid, number)
            except (ProcessLookupError, PermissionError):
                # macOS reports a group of already dead processes as a permission error.
                return False
            return True


def _wait_until_gone(is_running: Callable[[], bool]) -> None:
    deadline = time.monotonic() + _EXIT_SECONDS
    while is_running():
        if time.monotonic() > deadline:
            logger.warning("A killed side-runtime worker has not exited yet.")
            return
        time.sleep(_POLL_SECONDS)


__all__ = ["ProcessTree"]
