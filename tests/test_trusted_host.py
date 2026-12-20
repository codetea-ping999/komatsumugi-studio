"""The API rejects requests whose Host header is not a name it serves.

Without this check a web page can use DNS rebinding to point its own host
name at 127.0.0.1 and read the unauthenticated API as if it were same-origin.
"""

from __future__ import annotations

import os
import unittest
from unittest import mock

from fastapi.testclient import TestClient

from apps.api.main import _allowed_hosts, create_app


class TrustedHostTests(unittest.TestCase):
    def _client(self) -> TestClient:
        return TestClient(create_app(start_job_runner=False))

    def test_loopback_hosts_are_served(self) -> None:
        with self._client() as client:
            for host in ("127.0.0.1:8000", "localhost:8000", "[::1]:8000"):
                with self.subTest(host=host):
                    response = client.get("/health", headers={"host": host})
                    self.assertEqual(response.status_code, 200)

    def test_rebound_host_name_is_rejected(self) -> None:
        with self._client() as client:
            response = client.get("/health", headers={"host": "attacker.example:8000"})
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
