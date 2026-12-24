"""The API rejects requests whose Host header is not a name it serves.

Without this check a web page can use DNS rebinding to point its own host
name at 127.0.0.1 and read the unauthenticated API as if it were same-origin.
"""

from __future__ import annotations

import os
import unittest
from unittest import mock

from fastapi.testclient import TestClient

from apps.api.host_check import host_from_header
from apps.api.main import _allowed_hosts, create_app


class HostHeaderParsingTests(unittest.TestCase):
    def test_host_and_port_forms(self) -> None:
        cases = {
            "127.0.0.1:8000": "127.0.0.1",
            "127.0.0.1": "127.0.0.1",
            "Localhost:8000": "localhost",
            "[::1]:8000": "::1",
            "[::1]": "::1",
            "studio.tailnet.ts.net": "studio.tailnet.ts.net",
        }
        for raw, expected in cases.items():
            with self.subTest(raw=raw):
                self.assertEqual(host_from_header(raw), expected)

    def test_malformed_values_are_rejected(self) -> None:
        for raw in (
            None,
            "",
            "   ",
            "::1",
            "[::1",
            "[::1]x",
            "[::1]:abc",
            "host:port",
            "a:b:c",
            "[localhost]:8000",
            "[127.0.0.1]",
            "[]",
        ):
            with self.subTest(raw=raw):
                self.assertIsNone(host_from_header(raw))


class TrustedHostTests(unittest.TestCase):
    def _client(self) -> TestClient:
        return TestClient(create_app(start_job_runner=False))

    def test_loopback_hosts_are_served(self) -> None:
        with self._client() as client:
            for host in ("127.0.0.1:8000", "localhost:8000", "LOCALHOST", "[::1]:8000", "[::1]"):
                with self.subTest(host=host):
                    response = client.get("/health", headers={"host": host})
                    self.assertEqual(response.status_code, 200)

    def test_rebound_host_name_is_rejected(self) -> None:
        with self._client() as client:
            for host in (
                "attacker.example:8000",
                "[::2]:8000",
                "127.0.0.1.attacker.example",
                "[localhost]:8000",
                "[127.0.0.1]",
            ):
                with self.subTest(host=host):
                    response = client.get("/health", headers={"host": host})
                    self.assertEqual(response.status_code, 400)

    def test_extra_hosts_come_from_the_environment(self) -> None:
        env = {"API_HOST": "192.168.1.25", "API_ALLOWED_HOSTS": "studio.tailnet.ts.net, , other"}
        with mock.patch.dict(os.environ, env):
            hosts = _allowed_hosts()
        self.assertIn("192.168.1.25", hosts)
        self.assertIn("studio.tailnet.ts.net", hosts)
        self.assertIn("other", hosts)
        self.assertNotIn("", hosts)

    def test_wildcard_bind_address_is_not_a_host_name(self) -> None:
        with mock.patch.dict(os.environ, {"API_HOST": "0.0.0.0", "API_ALLOWED_HOSTS": ""}):
            self.assertNotIn("0.0.0.0", _allowed_hosts())


if __name__ == "__main__":
    unittest.main()


class RejectionTests(unittest.TestCase):
    def test_http_rejection_says_how_to_allow_the_name(self) -> None:
        with TestClient(create_app(start_job_runner=False)) as client:
            response = client.get("/health", headers={"host": "attacker.example"})
        self.assertEqual(response.status_code, 400)
        self.assertIn("API_ALLOWED_HOSTS", response.text)

    def test_websocket_with_a_foreign_host_is_closed_not_answered_with_http(self) -> None:
        import asyncio

        from apps.api.host_check import HostCheckMiddleware

        async def app(scope, receive, send):  # pragma: no cover - must not run
            raise AssertionError("the application must not see a rejected request")

        sent: list[dict] = []

        async def receive():
            return {"type": "websocket.connect"}

        async def send(message):
            sent.append(message)

        scope = {"type": "websocket", "headers": [(b"host", b"attacker.example")]}
        asyncio.run(HostCheckMiddleware(app, ["127.0.0.1"])(scope, receive, send))
        self.assertEqual(sent, [{"type": "websocket.close", "code": 1008}])

    def test_websocket_with_an_allowed_host_reaches_the_app(self) -> None:
        import asyncio

        from apps.api.host_check import HostCheckMiddleware

        reached: list[bool] = []

        async def app(scope, receive, send):
            reached.append(True)

        scope = {"type": "websocket", "headers": [(b"host", b"localhost:8000")]}
        asyncio.run(HostCheckMiddleware(app, ["localhost"])(scope, None, None))
        self.assertEqual(reached, [True])


class HostBoundaryTests(unittest.TestCase):
    def test_testserver_is_not_a_default_served_name(self) -> None:
        with mock.patch.dict(os.environ, {"API_HOST": "", "API_ALLOWED_HOSTS": ""}):
            self.assertEqual(_allowed_hosts(), ["127.0.0.1", "localhost", "::1"])

    def test_testserver_requires_an_explicit_host_setting(self) -> None:
        with mock.patch.dict(
            os.environ, {"API_HOST": "", "API_ALLOWED_HOSTS": "testserver, studio.local"}
        ):
            self.assertEqual(
                _allowed_hosts(), ["127.0.0.1", "localhost", "::1", "testserver", "studio.local"]
            )

    def _invoke(self, scope_type, headers):
        import asyncio

        from apps.api.host_check import HostCheckMiddleware

        reached = []
        sent = []

        async def app(scope, receive, send):
            reached.append(scope["type"])

        async def receive():
            return {"type": "websocket.connect"}

        async def send(message):
            sent.append(message)

        scope = {"type": scope_type, "headers": headers}
        asyncio.run(HostCheckMiddleware(app, ["localhost"])(scope, receive, send))
        return reached, sent

    def test_http_requires_exactly_one_host(self) -> None:
        single = [(b"host", b"localhost:8000")]
        self.assertEqual(self._invoke("http", single), (["http"], []))
        for duplicate in (
            [],
            single + single,
            single + [(b"host", b"unserved.invalid")],
            [(b"host", b"unserved.invalid")] + single,
            single + [(b"Host", b"localhost")],
        ):
            with self.subTest(headers=duplicate):
                reached, sent = self._invoke("http", duplicate)
                self.assertEqual(reached, [])
                self.assertEqual(sent[0]["type"], "http.response.start")
                self.assertEqual(sent[0]["status"], 400)

    def test_websocket_requires_exactly_one_host(self) -> None:
        single = [(b"host", b"localhost:8000")]
        self.assertEqual(self._invoke("websocket", single), (["websocket"], []))
        for duplicate in ([], single + single, single + [(b"host", b"unserved.invalid")]):
            with self.subTest(headers=duplicate):
                reached, sent = self._invoke("websocket", duplicate)
                self.assertEqual(reached, [])
                self.assertEqual(sent, [{"type": "websocket.close", "code": 1008}])

