"""Per-device API token authentication (issue #483).

Covers the hashed token store, the operator CLI, and the middleware that
requires a bearer token on every route when ``REQUIRE_DEVICE_TOKEN`` is on.
"""

from __future__ import annotations

import contextlib
import errno
import io
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread
import unittest

from core.auth import DeviceTokenConfigError, DeviceTokenError, DeviceTokenStore
from core.auth.config import env_flag
from core.auth.device_tokens import _acquire, _LockBusy, interprocess_lock

REPO_ROOT = Path(__file__).resolve().parents[1]

try:
    from fastapi.testclient import TestClient

    from apps.api.main import create_app
    from bootstrap import create_application_services
except ModuleNotFoundError as exc:
    IMPORT_ERROR: ModuleNotFoundError | None = exc
else:
    IMPORT_ERROR = None


class DeviceTokenStoreTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.path = Path(self._tmp.name) / "device_tokens.json"
        self.store = DeviceTokenStore(self.path)

    def test_plaintext_is_returned_once_and_only_its_hash_is_stored(self) -> None:
        record, plaintext = self.store.create("iPhone")

        self.assertTrue(plaintext.startswith("cas_"))
        on_disk = self.path.read_text(encoding="utf-8")
        self.assertNotIn(plaintext, on_disk)
        self.assertIn(record.token_hash, on_disk)
        self.assertNotIn("token_hash", json.dumps(record.to_public_dict()))
        self.assertEqual(self.store.verify(plaintext).id, record.id)  # type: ignore[union-attr]

    def test_unknown_empty_and_oversized_tokens_do_not_verify(self) -> None:
        self.store.create("iPhone")

        self.assertIsNone(self.store.verify("cas_nope"))
        self.assertIsNone(self.store.verify(""))
        self.assertIsNone(self.store.verify("x" * 5000))

    def test_each_token_is_distinct_and_names_are_validated(self) -> None:
        _, first = self.store.create("iPad")
        _, second = self.store.create("iPad")

        self.assertNotEqual(first, second)
        with self.assertRaises(DeviceTokenError):
            self.store.create("   ")
        with self.assertRaises(DeviceTokenError):
            self.store.create("n" * 200)

    def test_revoked_token_stops_verifying_in_another_store_instance(self) -> None:
        # The API process and the CLI hold separate store objects on one file.
        record, plaintext = self.store.create("iPhone")
        api_side = DeviceTokenStore(self.path)
        self.assertIsNotNone(api_side.verify(plaintext))

        DeviceTokenStore(self.path).revoke(record.id)

        self.assertIsNone(api_side.verify(plaintext))
        listed = api_side.list_tokens()
        self.assertTrue(listed[0].revoked)

    def test_revoke_unknown_id_fails_and_repeat_revoke_keeps_first_time(self) -> None:
        record, _ = self.store.create("iPhone")
        with self.assertRaises(DeviceTokenError):
            self.store.revoke("deadbeef")

        first = self.store.revoke(record.id)
        again = self.store.revoke(record.id)
        self.assertEqual(first.revoked_at, again.revoked_at)

    def test_unreadable_file_fails_closed_instead_of_looking_empty(self) -> None:
        self.path.write_text("{not json", encoding="utf-8")

        with self.assertRaises(DeviceTokenError):
            self.store.verify("cas_anything")
        with self.assertRaises(DeviceTokenError):
            self.store.create("iPhone")

    def test_missing_file_means_no_tokens(self) -> None:
        self.assertEqual(self.store.list_tokens(), [])
        self.assertIsNone(self.store.verify("cas_anything"))

    def test_broken_utf8_is_a_store_error_not_a_crash(self) -> None:
        self.path.write_bytes(b'{"version": 1, "tokens": [\xff\xfe]}')

        with self.assertRaises(DeviceTokenError):
            self.store.verify("cas_anything")
        with self.assertRaises(DeviceTokenError):
            self.store.list_tokens()

    def test_malformed_but_valid_json_is_a_store_error(self) -> None:
        good = {
            "id": "a1b2c3d4",
            "name": "iPhone",
            "token_hash": "0" * 64,
            "created_at": "2026-12-16T00:00:00+00:00",
            "revoked_at": None,
        }
        broken_payloads = {
            "top level is a list": [],
            "top level is a string": "tokens",
            "no version": {"tokens": []},
            "future version": {"version": 2, "tokens": []},
            "tokens is not a list": {"version": 1, "tokens": {}},
            "item is a string": {"version": 1, "tokens": ["x"]},
            "item is null": {"version": 1, "tokens": [None]},
            "missing hash": {"version": 1, "tokens": [{**good, "token_hash": None}]},
            "hash is a number": {"version": 1, "tokens": [{**good, "token_hash": 5}]},
            "name is empty": {"version": 1, "tokens": [{**good, "name": ""}]},
            "bad date": {"version": 1, "tokens": [{**good, "created_at": "yesterday"}]},
            "revoked_at is a number": {"version": 1, "tokens": [{**good, "revoked_at": 7}]},
            "revoked_at is empty": {"version": 1, "tokens": [{**good, "revoked_at": ""}]},
            "revoked_at is absent": {
                "version": 1,
                "tokens": [{key: value for key, value in good.items() if key != "revoked_at"}],
            },
            "duplicate id": {"version": 1, "tokens": [good, {**good, "token_hash": "1" * 64}]},
            "duplicate hash": {"version": 1, "tokens": [good, {**good, "id": "ffffffff"}]},
        }

        for label, payload in broken_payloads.items():
            with self.subTest(label):
                self.path.write_text(json.dumps(payload), encoding="utf-8")
                with self.assertRaises(DeviceTokenError):
                    self.store.verify("cas_anything")
                with self.assertRaises(DeviceTokenError):
                    DeviceTokenStore(self.path).create("iPhone")

    def test_malformed_revocation_cannot_restore_token_or_be_overwritten(self) -> None:
        record, plaintext = self.store.create("iPhone")
        self.store.revoke(record.id)
        revoked = json.loads(self.path.read_text(encoding="utf-8"))
        for malformed in ("empty", "missing"):
            with self.subTest(malformed=malformed):
                payload = json.loads(json.dumps(revoked))
                if malformed == "empty":
                    payload["tokens"][0]["revoked_at"] = ""
                else:
                    del payload["tokens"][0]["revoked_at"]
                raw = json.dumps(payload)
                self.path.write_text(raw, encoding="utf-8")
                fresh = DeviceTokenStore(self.path)
                with self.assertRaises(DeviceTokenError):
                    fresh.verify(plaintext)
                with self.assertRaises(DeviceTokenError):
                    fresh.create("iPad")
                with self.assertRaises(DeviceTokenError):
                    fresh.revoke(record.id)
                self.assertEqual(self.path.read_text(encoding="utf-8"), raw)

    def test_a_valid_file_still_loads_after_the_validation_rules(self) -> None:
        record, plaintext = self.store.create("iPhone")
        self.store.revoke(record.id)
        _, other = self.store.create("iPad")

        fresh = DeviceTokenStore(self.path)
        self.assertEqual(len(fresh.list_tokens()), 2)
        self.assertIsNone(fresh.verify(plaintext))
        self.assertIsNotNone(fresh.verify(other))

    def test_revoke_waits_for_the_file_lock_held_by_another_process_or_handle(self) -> None:
        record, plaintext = self.store.create("iPhone")
        finished = []

        def revoke() -> None:
            DeviceTokenStore(self.path).revoke(record.id)
            finished.append(True)

        with interprocess_lock(self.path):
            worker = Thread(target=revoke)
            worker.start()
            worker.join(timeout=0.5)
            self.assertTrue(worker.is_alive(), "revoke must block while the lock is held")
            self.assertEqual(finished, [])
        worker.join(timeout=10)

        self.assertEqual(finished, [True])
        self.assertIsNone(self.store.verify(plaintext))

    def test_concurrent_cli_creates_never_undo_a_revocation(self) -> None:
        # Separate OS processes, like real CLI runs. Without a cross-process
        # lock, a create that read the file before the revoke would write back
        # a stale snapshot and bring the revoked token back to life.
        victims = [self.store.create(f"old-{index}") for index in range(6)]
        script = (
            "import sys\n"
            "from core.auth import DeviceTokenStore\n"
            "store = DeviceTokenStore(sys.argv[1])\n"
            "for index in range(8):\n"
            "    store.create(f'{sys.argv[2]}-{index}')\n"
        )
        creators = [
            subprocess.Popen(
                [sys.executable, "-c", script, str(self.path), f"proc{number}"],
                cwd=REPO_ROOT,
            )
            for number in range(4)
        ]
        for record, _ in victims:
            DeviceTokenStore(self.path).revoke(record.id)
        for process in creators:
            self.assertEqual(process.wait(timeout=120), 0)

        final = DeviceTokenStore(self.path)
        records = final.list_tokens()
        self.assertEqual(len(records), 6 + 4 * 8, "no create may be lost")
        for record, plaintext in victims:
            self.assertIsNone(final.verify(plaintext), record.id)
        self.assertEqual(sum(1 for record in records if record.revoked), 6)


class LockAcquisitionTests(unittest.TestCase):
    """The lock must never hang an emergency revoke (reviewer follow-up, Windows retry loop)."""

    def test_permanent_error_stops_at_once_without_retrying(self) -> None:
        calls: list[int] = []
        sleeps: list[float] = []

        def failing_lock(_handle: object) -> None:
            calls.append(1)
            raise OSError(errno.EIO, "disk on fire")

        with self.assertRaises(DeviceTokenError) as caught:
            _acquire(
                None,  # type: ignore[arg-type]
                timeout=30,
                try_lock=failing_lock,
                sleep=sleeps.append,
                monotonic=lambda: 0.0,
            )

        self.assertEqual(len(calls), 1)
        self.assertEqual(sleeps, [])
        self.assertIn("disk on fire", str(caught.exception))

    def test_contention_that_never_clears_times_out_with_a_clear_error(self) -> None:
        clock = [0.0]
        calls: list[int] = []

        def busy(_handle: object) -> None:
            calls.append(1)
            raise _LockBusy

        def sleep(seconds: float) -> None:
            clock[0] += seconds

        with self.assertRaises(DeviceTokenError) as caught:
            _acquire(
                None,  # type: ignore[arg-type]
                timeout=1.0,
                try_lock=busy,
                sleep=sleep,
                monotonic=lambda: clock[0],
            )

        self.assertIn("Timed out", str(caught.exception))
        self.assertGreater(len(calls), 1, "contention is retried")
        self.assertLess(len(calls), 200, "but only until the deadline")

    def test_lock_is_taken_once_the_other_holder_lets_go(self) -> None:
        clock = [0.0]
        attempts = [0]

        def busy_three_times(_handle: object) -> None:
            attempts[0] += 1
            if attempts[0] <= 3:
                raise _LockBusy

        def sleep(seconds: float) -> None:
            clock[0] += seconds

        _acquire(
            None,  # type: ignore[arg-type]
            timeout=5.0,
            try_lock=busy_three_times,
            sleep=sleep,
            monotonic=lambda: clock[0],
        )

        self.assertEqual(attempts[0], 4)

    def test_real_lock_held_elsewhere_times_out_instead_of_hanging(self) -> None:
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "device_tokens.json"
            with interprocess_lock(path):
                with self.assertRaises(DeviceTokenError) as caught:
                    with interprocess_lock(path, timeout=0.2):
                        self.fail("the second holder must not get the lock")
            self.assertIn("Timed out", str(caught.exception))
            # Released again: the next holder gets it at once.
            with interprocess_lock(path, timeout=0.2):
                pass

    def test_unusable_lock_file_is_a_store_error(self) -> None:
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "device_tokens.json"
            # A directory cannot be opened as a file.
            (Path(tmp) / "device_tokens.json.lock").mkdir()

            with self.assertRaises(DeviceTokenError):
                DeviceTokenStore(path).create("iPhone")
            with self.assertRaises(DeviceTokenError):
                DeviceTokenStore(path).revoke("deadbeef")


class DeviceTokenConfigTests(unittest.TestCase):
    def _env(self, **values: str):  # type: ignore[no-untyped-def]
        from unittest import mock

        cleaned = {
            key: value
            for key, value in os.environ.items()
            if key not in ("REQUIRE_DEVICE_TOKEN", "DEVICE_TOKEN_ALLOW_LOOPBACK")
        }
        return mock.patch.dict("os.environ", {**cleaned, **values}, clear=True)

    def test_unset_keeps_the_existing_defaults(self) -> None:
        with self._env():
            self.assertFalse(env_flag("REQUIRE_DEVICE_TOKEN", default=False))
            self.assertTrue(env_flag("DEVICE_TOKEN_ALLOW_LOOPBACK", default=True))

    def test_known_words_are_accepted_in_any_case(self) -> None:
        for word in ("1", "true", "TRUE", " yes ", "On"):
            with self._env(REQUIRE_DEVICE_TOKEN=word):
                self.assertTrue(env_flag("REQUIRE_DEVICE_TOKEN", default=False), word)
        for word in ("0", "false", "False", "no", " OFF "):
            with self._env(DEVICE_TOKEN_ALLOW_LOOPBACK=word):
                self.assertFalse(env_flag("DEVICE_TOKEN_ALLOW_LOOPBACK", default=True), word)

    def test_unknown_values_are_errors_that_name_the_variable(self) -> None:
        for word in ("maybe", "2", "tru", "enabled", "ture", "", "  "):
            with self.subTest(word):
                with self._env(REQUIRE_DEVICE_TOKEN=word):
                    with self.assertRaises(DeviceTokenConfigError) as caught:
                        env_flag("REQUIRE_DEVICE_TOKEN", default=False)
                self.assertIn("REQUIRE_DEVICE_TOKEN", str(caught.exception))


@unittest.skipIf(IMPORT_ERROR is not None, f"missing dependency: {IMPORT_ERROR}")
class DeviceTokenMiddlewareTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name)
        (self.root / "outputs/images").mkdir(parents=True)
        (self.root / "outputs/images/a.txt").write_text("output-bytes", encoding="utf-8")
        self.store = DeviceTokenStore(self.root / "device_tokens.json")
        self.record, self.token = self.store.create("iPhone")

    def _app(self, **kwargs):  # type: ignore[no-untyped-def]
        services = create_application_services(
            db_path=self.root / "jobs.db",
            output_dir=self.root / "outputs/images",
        )
        return create_app(
            services, start_job_runner=False, web_dist_dir=self.root / "nodist", **kwargs
        )

    def _remote(self, app=None):  # type: ignore[no-untyped-def]
        """A client that is not loopback, like a tailnet device."""

        app = app or self._app(require_device_token=True, device_token_store=self.store)
        return TestClient(app)

    def test_off_by_default_so_nothing_changes_for_local_use(self) -> None:
        client = TestClient(self._app())

        self.assertEqual(client.get("/health").status_code, 200)

    def test_missing_token_gets_401_with_a_stable_body(self) -> None:
        response = self._remote().get("/health")

        self.assertEqual(response.status_code, 401)
        self.assertEqual(response.json()["detail"]["code"], "device_token_required")
        self.assertIn("message", response.json()["detail"])
        self.assertTrue(response.headers["www-authenticate"].startswith("Bearer"))

    def test_invalid_token_and_wrong_scheme_get_401(self) -> None:
        client = self._remote()

        bad = client.get("/health", headers={"Authorization": "Bearer cas_wrong"})
        self.assertEqual(bad.status_code, 401)
        self.assertEqual(bad.json()["detail"]["code"], "device_token_invalid")

        basic = client.get("/health", headers={"Authorization": f"Basic {self.token}"})
        self.assertEqual(basic.status_code, 401)
        self.assertEqual(basic.json()["detail"]["code"], "device_token_required")

    def test_valid_token_passes_on_the_api_and_the_outputs_mount(self) -> None:
        client = self._remote()
        headers = {"Authorization": f"Bearer {self.token}"}

        self.assertEqual(client.get("/health", headers=headers).status_code, 200)
        outputs = client.get("/outputs/images/a.txt", headers=headers)
        self.assertEqual(outputs.status_code, 200)
        self.assertEqual(outputs.text, "output-bytes")

    def test_outputs_mount_requires_the_same_token(self) -> None:
        client = self._remote()

        self.assertEqual(client.get("/outputs/images/a.txt").status_code, 401)
        bad = client.get("/outputs/images/a.txt", headers={"Authorization": "Bearer cas_wrong"})
        self.assertEqual(bad.status_code, 401)

    def test_unknown_paths_do_not_reveal_whether_they_exist(self) -> None:
        self.assertEqual(self._remote().get("/no/such/route").status_code, 401)

    def test_revoked_token_gets_401_on_the_next_request(self) -> None:
        client = self._remote()
        headers = {"Authorization": f"Bearer {self.token}"}
        self.assertEqual(client.get("/health", headers=headers).status_code, 200)

        DeviceTokenStore(self.store.path).revoke(self.record.id)

        after = client.get("/health", headers=headers)
        self.assertEqual(after.status_code, 401)
        self.assertEqual(after.json()["detail"]["code"], "device_token_invalid")
        self.assertEqual(client.get("/outputs/images/a.txt", headers=headers).status_code, 401)

    def test_direct_loopback_stays_open_for_local_development(self) -> None:
        app = self._app(require_device_token=True, device_token_store=self.store)
        client = TestClient(app, client=("127.0.0.1", 50000))

        self.assertEqual(client.get("/health").status_code, 200)
        self.assertEqual(client.get("/outputs/images/a.txt").status_code, 200)

    def test_loopback_through_a_proxy_needs_a_token(self) -> None:
        # `tailscale serve` connects from loopback but adds forwarding headers.
        app = self._app(require_device_token=True, device_token_store=self.store)
        client = TestClient(app, client=("127.0.0.1", 50000))

        for header in ("X-Forwarded-For", "Forwarded", "X-Real-IP", "Tailscale-User-Login"):
            response = client.get("/health", headers={header: "100.64.0.9"})
            self.assertEqual(response.status_code, 401, header)

        proxied = client.get(
            "/health",
            headers={"X-Forwarded-For": "100.64.0.9", "Authorization": f"Bearer {self.token}"},
        )
        self.assertEqual(proxied.status_code, 200)

    def test_loopback_exemption_can_be_turned_off(self) -> None:
        app = self._app(
            require_device_token=True,
            device_token_store=self.store,
            device_token_allow_loopback=False,
        )
        client = TestClient(app, client=("127.0.0.1", 50000))

        self.assertEqual(client.get("/health").status_code, 401)
        ok = client.get("/health", headers={"Authorization": f"Bearer {self.token}"})
        self.assertEqual(ok.status_code, 200)

    def test_loopback_environment_switch(self) -> None:
        from unittest import mock

        with mock.patch.dict("os.environ", {"DEVICE_TOKEN_ALLOW_LOOPBACK": "false"}):
            app = self._app(require_device_token=True, device_token_store=self.store)
        self.assertEqual(TestClient(app, client=("127.0.0.1", 1)).get("/health").status_code, 401)

        with mock.patch.dict("os.environ", {"DEVICE_TOKEN_ALLOW_LOOPBACK": "true"}):
            app = self._app(require_device_token=True, device_token_store=self.store)
        self.assertEqual(TestClient(app, client=("127.0.0.1", 1)).get("/health").status_code, 200)

    def test_ipv6_and_mapped_loopback_count_as_local(self) -> None:
        app = self._app(require_device_token=True, device_token_store=self.store)

        for host in ("::1", "::ffff:127.0.0.1"):
            client = TestClient(app, client=(host, 50000))
            self.assertEqual(client.get("/health").status_code, 200, host)

    def test_a_public_address_is_never_treated_as_local(self) -> None:
        app = self._app(require_device_token=True, device_token_store=self.store)
        client = TestClient(app, client=("100.64.0.9", 50000))

        self.assertEqual(client.get("/health").status_code, 401)

    def test_unreadable_token_file_refuses_remote_requests_with_503(self) -> None:
        headers = {"Authorization": f"Bearer {self.token}"}
        broken_files = {
            "not json": b"{not json",
            "broken utf-8": b'{"version": 1, "tokens": [\xff]}',
            "wrong shape": b'{"version": 1, "tokens": ["x"]}',
            "wrong type": b"[]",
        }

        for label, content in broken_files.items():
            with self.subTest(label):
                self.store.path.write_bytes(content)
                response = self._remote().get("/health", headers=headers)
                self.assertEqual(response.status_code, 503)
                self.assertEqual(
                    response.json()["detail"]["code"], "device_token_store_unavailable"
                )

    def test_host_check_and_device_auth_share_one_boundary(self) -> None:
        from unittest import mock

        # Explicit allowlist intentionally removes pytest's testserver opt-in.
        with mock.patch.dict(
            "os.environ",
            {"API_HOST": "127.0.0.1", "API_ALLOWED_HOSTS": "studio.example.invalid"},
        ):
            app = self._app(require_device_token=True, device_token_store=self.store)
        local = TestClient(app, base_url="http://127.0.0.1:8000", client=("127.0.0.1", 50000))
        remote = TestClient(
            app, base_url="http://studio.example.invalid", client=("100.64.0.9", 50000)
        )
        proxy = {"Host": "studio.example.invalid", "X-Forwarded-For": "100.64.0.9"}
        auth = {"Authorization": f"Bearer {self.token}"}
        self.assertEqual(local.get("/health").status_code, 200)
        for path in ("/health", "/outputs/images/a.txt"):
            self.assertEqual(remote.get(path).status_code, 401)
            self.assertEqual(remote.get(path, headers=auth).status_code, 200)
            self.assertEqual(local.get(path, headers=proxy).status_code, 401)
            self.assertEqual(local.get(path, headers={**proxy, **auth}).status_code, 200)
            self.assertEqual(
                local.get(path, headers={**auth, "Host": "unlisted.example.invalid"}).status_code,
                400,
            )
            self.assertEqual(
                local.get(
                    path,
                    headers=[
                        ("Host", "127.0.0.1"),
                        ("Host", "127.0.0.1"),
                        ("Authorization", f"Bearer {self.token}"),
                    ],
                ).status_code,
                400,
            )
        self.store.revoke(self.record.id)
        self.assertEqual(remote.get("/health", headers=auth).status_code, 401)

    def test_malformed_revocation_returns_503_for_the_actual_token(self) -> None:
        self.store.revoke(self.record.id)
        payload = json.loads(self.store.path.read_text(encoding="utf-8"))
        payload["tokens"][0]["revoked_at"] = ""
        self.store.path.write_text(json.dumps(payload), encoding="utf-8")
        with self.subTest(malformed="empty"):
            client = TestClient(
                self._app(require_device_token=True, device_token_store=self.store),
                base_url="http://127.0.0.1:8000",
                client=("100.64.0.9", 50000),
            )
            response = client.get("/health", headers={"Authorization": f"Bearer {self.token}"})
            self.assertEqual(response.status_code, 503)
            self.assertEqual(response.json()["detail"]["code"], "device_token_store_unavailable")

    def test_error_responses_still_carry_cors_headers_for_the_web_ui(self) -> None:
        client = self._remote()
        origin = "http://localhost:5173"

        preflight = client.options(
            "/health",
            headers={"Origin": origin, "Access-Control-Request-Method": "GET"},
        )
        self.assertEqual(preflight.status_code, 200)

        denied = client.get("/health", headers={"Origin": origin})
        self.assertEqual(denied.status_code, 401)
        self.assertEqual(denied.headers["access-control-allow-origin"], origin)

    def test_a_misspelled_switch_stops_startup_instead_of_loosening_auth(self) -> None:
        from unittest import mock

        for name in ("REQUIRE_DEVICE_TOKEN", "DEVICE_TOKEN_ALLOW_LOOPBACK"):
            for word in ("ture", "enabled", ""):
                with self.subTest(name=name, word=word):
                    with mock.patch.dict("os.environ", {name: word}):
                        with self.assertRaises(DeviceTokenConfigError) as caught:
                            self._app()
                    self.assertIn(name, str(caught.exception))

    def test_an_explicit_argument_wins_over_a_bad_environment_value(self) -> None:
        from unittest import mock

        with mock.patch.dict("os.environ", {"REQUIRE_DEVICE_TOKEN": "ture"}):
            client = TestClient(
                self._app(require_device_token=True, device_token_store=self.store)
            )
        self.assertEqual(client.get("/health").status_code, 401)

    def test_environment_switch_turns_the_check_on(self) -> None:
        from unittest import mock

        with mock.patch.dict("os.environ", {"REQUIRE_DEVICE_TOKEN": "true"}):
            client = TestClient(self._app(device_token_store=self.store))
        self.assertEqual(client.get("/health").status_code, 401)

        with mock.patch.dict("os.environ", {"REQUIRE_DEVICE_TOKEN": "0"}):
            client = TestClient(self._app(device_token_store=self.store))
        self.assertEqual(client.get("/health").status_code, 200)


class DeviceTokenCliTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.path = str(Path(self._tmp.name) / "device_tokens.json")

    def _run(self, *argv: str) -> tuple[int, str, str]:
        from scripts.device_tokens import main

        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = main(["--path", self.path, *argv])
        return code, out.getvalue(), err.getvalue()

    def test_create_list_revoke_round_trip(self) -> None:
        code, out, _ = self._run("create", "iPhone 15 Pro Max")
        self.assertEqual(code, 0)
        token = next(line for line in out.splitlines() if line.startswith("cas_"))
        store = DeviceTokenStore(self.path)
        self.assertIsNotNone(store.verify(token))

        code, listing, _ = self._run("list")
        self.assertEqual(code, 0)
        self.assertIn("iPhone 15 Pro Max", listing)
        self.assertIn("active", listing)
        self.assertNotIn(token, listing)

        token_id = store.list_tokens()[0].id
        self.assertEqual(self._run("revoke", token_id)[0], 0)
        self.assertIsNone(store.verify(token))
        self.assertIn("revoked", self._run("list")[1])

    def test_list_json_never_includes_hashes_or_tokens(self) -> None:
        self._run("create", "iPad")

        code, out, _ = self._run("list", "--json")

        self.assertEqual(code, 0)
        self.assertNotIn("token_hash", out)
        self.assertEqual(json.loads(out)[0]["name"], "iPad")

    def test_revoking_an_unknown_id_exits_nonzero(self) -> None:
        code, _, err = self._run("revoke", "deadbeef")

        self.assertEqual(code, 1)
        self.assertIn("deadbeef", err)


if __name__ == "__main__":
    unittest.main()
