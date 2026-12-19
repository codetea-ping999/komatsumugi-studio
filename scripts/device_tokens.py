"""Create, list and revoke per-device API tokens.

    python scripts/device_tokens.py create "iPhone 15 Pro Max"
    python scripts/device_tokens.py list
    python scripts/device_tokens.py revoke <id>

The API only checks tokens when ``REQUIRE_DEVICE_TOKEN=true``. The token file
sits next to ``DB_PATH`` (override with ``DEVICE_TOKENS_PATH``). Revoking takes
effect on the API's next request; no restart is needed.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
from typing import Sequence

# Keep a fresh checkout free of __pycache__ files.
sys.dont_write_bytecode = True

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from core.auth.device_tokens import DeviceTokenError, DeviceTokenStore  # noqa: E402


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument(
        "--path", help="token file (default: DEVICE_TOKENS_PATH, else next to DB_PATH)"
    )
    commands = parser.add_subparsers(dest="command", required=True)

    create = commands.add_parser("create", help="make a token; the plaintext is shown once")
    create.add_argument("name", help="a label for the device, such as 'iPhone 15 Pro Max'")

    listing = commands.add_parser("list", help="show tokens (never the token itself)")
    listing.add_argument("--json", action="store_true", help="print JSON")

    revoke = commands.add_parser("revoke", help="cut a device off")
    revoke.add_argument("id", help="the id shown by 'create' or 'list'")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    store = DeviceTokenStore(args.path)
    try:
        if args.command == "create":
            record, plaintext = store.create(args.name)
            print(f"Created device token {record.id} for {record.name!r}.")
            print("Copy it now. It is not stored and cannot be shown again:")
            print()
            print(plaintext)
            return 0
        if args.command == "list":
            records = store.list_tokens()
            if args.json:
                print(json.dumps([record.to_public_dict() for record in records], indent=2))
                return 0
            if not records:
                print("No device tokens.")
                return 0
            for record in records:
                state = "active"
                if record.revoked_at is not None:
                    state = f"revoked {record.revoked_at:%Y-%m-%d %H:%M}Z"
                created = f"{record.created_at:%Y-%m-%d %H:%M}Z"
                print(f"{record.id}  {state:<26}  {created}  {record.name}")
            return 0
        record = store.revoke(args.id)
        print(f"Revoked device token {record.id} ({record.name!r}).")
        return 0
    except DeviceTokenError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
