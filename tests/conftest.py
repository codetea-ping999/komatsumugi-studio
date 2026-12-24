"""Opt the in-process HTTP TestClient host in during pytest only."""

import os


def pytest_configure(config) -> None:
    # create_app() can run at import/collection, so a per-test fixture is too late.
    # Use the normal explicit allowlist instead of a production testing mode.
    key = "API_ALLOWED_HOSTS"
    previous = os.environ.get(key)
    names = [name.strip() for name in (previous or "").split(",") if name.strip()]
    if not any(name.lower() == "testserver" for name in names):
        names.append("testserver")
    os.environ[key] = ",".join(names)

    def restore() -> None:
        if previous is None:
            os.environ.pop(key, None)
        else:
            os.environ[key] = previous

    config.add_cleanup(restore)
