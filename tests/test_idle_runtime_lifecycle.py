from threading import Event, Thread, current_thread
import time

import pytest
from fastapi.testclient import TestClient

from apps.api.main import _configured_runtime_idle_seconds, create_app
from bootstrap import create_application_services
from core.models.cache import ModelRuntimeCache
from core.models.service import ModelService, RuntimeAdmissionController


class Clock:
    now = 0.0

    def __call__(self):
        return self.now


def _leased(cache, key="image"):
    reservation = cache.acquire_or_reserve(key, "image")
    return cache.publish_ready_and_pin(key, reservation, object())


def test_only_last_release_starts_idle_window_and_next_load_is_fresh():
    clock = Clock()
    retired = []
    cache = ModelRuntimeCache(clock=clock, on_evict=lambda key, runtime: retired.append(key))
    original = _leased(cache)
    assert cache.acquire_or_reserve("image", "image") is original
    clock.now = 100.0
    cache.release_lease("image", original)
    assert not cache.retire_one_expired_lease_runtime(30)
    assert cache.runtime_metrics()["leased"] == 1
    clock.now = 130.0
    cache.release_lease("image", original)
    clock.now = 159.99
    assert not cache.retire_one_expired_lease_runtime(30)
    clock.now = 160.0
    assert cache.retire_one_expired_lease_runtime(30)
    assert cache.runtime_metrics()["resident"] == 0
    assert cache.runtime_metrics()["idle_retirements"] == 1
    refreshed = _leased(cache)
    assert refreshed.generation > original.generation
    assert retired == ["image"]


def test_legacy_get_is_never_automatically_retired_even_after_new_lease():
    clock = Clock()
    cache = ModelRuntimeCache(clock=clock)
    entry = _leased(cache)
    cache.release_lease("image", entry)
    assert cache.get("image") is entry.runtime
    entry = cache.acquire_or_reserve("image", "image")
    cache.release_lease("image", entry)
    clock.now = 100.0
    assert not cache.retire_one_expired_lease_runtime(30)
    assert cache.runtime_metrics()["resident"] == 1


def test_release_while_another_thread_holds_admission_is_skipped():
    clock = Clock()
    cache = ModelRuntimeCache(clock=clock)
    cache.release_lease("image", _leased(cache))
    clock.now = 100.0
    gate = RuntimeAdmissionController(1)
    service = ModelService(None, None, None, cache, admission=gate)
    attempted = []
    with _admitted(gate):
        t = Thread(target=lambda: attempted.append(service.retire_expired_idle_runtime(30)))
        t.start()
        t.join(2)
        assert not t.is_alive()
    assert attempted == [False]
    assert cache.runtime_metrics()["resident"] == 1
    assert service.retire_expired_idle_runtime(30)


class _admitted:
    def __init__(self, gate):
        self.gate = gate

    def __enter__(self):
        assert self.gate.acquire(time.monotonic())
        return self.gate

    def __exit__(self, *_):
        self.gate.release(current_thread())


def test_idle_cleanup_does_not_hold_metadata_lock_and_serializes_admission():
    in_cleanup = Event()
    finish_cleanup = Event()
    clock = Clock()

    def cleanup(_key, _runtime):
        in_cleanup.set()
        assert finish_cleanup.wait(2)

    cache = ModelRuntimeCache(clock=clock, on_evict=cleanup)
    cache.release_lease("image", _leased(cache))
    clock.now = 100.0
    gate = RuntimeAdmissionController(1)
    service = ModelService(None, None, None, cache, admission=gate)
    result = []
    t = Thread(target=lambda: result.append(service.retire_expired_idle_runtime(30)))
    t.start()
    try:
        assert in_cleanup.wait(2)
        assert cache.runtime_metrics()["retiring"] == 1
        assert not gate.acquire(time.monotonic())
        assert not service.retire_expired_idle_runtime(30)
    finally:
        finish_cleanup.set()
        t.join(2)
    assert not t.is_alive() and result == [True]
    assert cache.runtime_metrics()["resident"] == 0


def test_sweep_does_not_run_with_nonexclusive_admission():
    clock = Clock()
    cache = ModelRuntimeCache(clock=clock)
    cache.release_lease("image", _leased(cache))
    clock.now = 100.0
    service = ModelService(None, None, None, cache, admission_capacity=2)
    assert not service.supports_idle_retirement
    assert not service.retire_expired_idle_runtime(30)


@pytest.mark.parametrize("env,expected", [("0", 0), ("59", 59), ("3600", 3600), ("29", 0), ("no", 0)])
def test_timeout_configuration_is_bounded(monkeypatch, env, expected):
    monkeypatch.setenv("MODEL_RUNTIME_IDLE_SECONDS", env)
    assert _configured_runtime_idle_seconds() == expected


def test_runtime_metrics_are_readonly_and_disabled_by_default(monkeypatch, tmp_path):
    monkeypatch.delenv("MODEL_RUNTIME_IDLE_SECONDS", raising=False)
    services = create_application_services(db_path=tmp_path / "jobs.db", output_dir=tmp_path / "outputs")
    with TestClient(create_app(services, start_job_runner=False)) as client:
        response = client.get("/metrics/runtime")
        assert response.status_code == 200
        assert response.json() == {
            "idle_timeout_seconds": 0, "resident": 0, "leased": 0, "loading": 0,
            "retiring": 0, "idle_eligible": 0, "idle_retirements": 0,
        }


def test_opt_in_lifespan_starts_and_stops_one_reaper(monkeypatch, tmp_path):
    from apps.api import main

    monkeypatch.setenv("MODEL_RUNTIME_IDLE_SECONDS", "60")
    started, stopped = Event(), Event()

    def reaper(_services, *, stop_event, idle_seconds):
        assert idle_seconds == 60
        started.set()
        if stop_event.wait(3):
            stopped.set()

    monkeypatch.setattr(main, "_run_runtime_idle_reaper", reaper)
    services = create_application_services(db_path=tmp_path / "jobs.db", output_dir=tmp_path / "outputs")
    with TestClient(create_app(services, start_job_runner=True)) as client:
        assert started.wait(2)
        assert client.get("/metrics/runtime").json()["idle_timeout_seconds"] == 60
    assert stopped.is_set()
