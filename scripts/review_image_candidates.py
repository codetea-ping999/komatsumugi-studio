"""Produce a local shortlist report from a trusted still-image review manifest."""

import argparse
import json
from pathlib import Path

from core.quality.candidate_review import review_candidates


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    args = parser.parse_args()
    try:
        manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
        if not isinstance(manifest, dict):
            raise ValueError("Manifest must be a JSON object.")
        report = review_candidates(manifest, args.manifest.parent)
    except (OSError, ValueError) as error:
        parser.exit(2, f"Cannot read review manifest: {error}\n")
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
