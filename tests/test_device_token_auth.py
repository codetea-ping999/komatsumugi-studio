"""Per-device API token authentication (issue #483).

Covers the hashed token store, the operator CLI, and the middleware that
requires a bearer token on every route when ``REQUIRE_DEVICE_TOKEN`` is on.
"""

from __future__ import annotations

import contextlib
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from core.auth import DeviceTokenError, DeviceTokenStore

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
        self.store.path.write_text("{not json", encoding="utf-8")

        response = self._remote().get("/health", headers={"Authorization": f"Bearer {self.token}"})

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
