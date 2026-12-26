"""``run_child`` must not leave GPU workers behind, whichever way the child ends."""

from __future__ import annotations

import os
from pathlib import Path
import subprocess
import sys

import pytest

from generators.audio.external_process import run_child

_CHILD = """
import os, subprocess, sys
worker = "import sys, time; print('up', flush=True); time.sleep(60)"
process = subprocess.Popen([sys.executable, "-c", worker], stdout=subprocess.PIPE)
process.stdout.readline()
print(f"worker={process.pid}", flush=True)
os._exit(int(sys.argv[1]))
"""


def _run(tmp_path: Path, exit_code: int) -> bool:
    return run_child(
        [sys.executable, "-c", _CHILD, str(exit_code)],
        label="Child",
        cwd=tmp_path,
        env=dict(os.environ),
        log_path=tmp_path / "child.log",
        should_stop=lambda: False,
        timeout_seconds=30,
    )


def _worker_is_running(tmp_path: Path) -> bool:
    log = (tmp_path / "child.log").read_text(encoding="utf-8")
    pid = int(log.split("worker=")[1].split()[0])
    if sys.platform == "win32":
        import ctypes

        kernel32 = ctypes.WinDLL("kernel32")
        kernel32.OpenProcess.restype = ctypes.c_void_p
        kernel32.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
        kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
        handle = kernel32.OpenProcess(0x00100000, False, pid)  # SYNCHRONIZE
        if not handle:
            return False
        try:
            return kernel32.WaitForSingleObject(handle, 0) != 0
        finally:
            kernel32.CloseHandle(handle)
    state = subprocess.run(
        ["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True, check=False
    ).stdout.strip()
    # A container without an init process may leave the killed worker as a zombie.
    return bool(state) and not state.startswith("Z")


def test_a_failed_child_takes_its_surviving_worker_with_it(tmp_path: Path) -> None:
    with pytest.raises(RuntimeError, match="exit code 1"):
        _run(tmp_path, 1)
    assert not _worker_is_running(tmp_path)


def test_a_finished_child_takes_its_surviving_worker_with_it(tmp_path: Path) -> None:
    assert _run(tmp_path, 0)
    assert not _worker_is_running(tmp_path)
