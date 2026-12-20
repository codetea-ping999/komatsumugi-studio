"""Opt-in local shortlist; image identity must be checked by a person."""

from __future__ import annotations

from hashlib import sha256
from io import BytesIO
from pathlib import Path
from typing import Any

from PIL import Image

CHECKS = ("subject_count", "hair", "eyes", "accessories", "costume")
MAX_BYTES = 32 * 1024 * 1024
MAX_PIXELS = 24_000_000


def _inspect(path: Path) -> tuple[str | None, str | None]:
    """Only objective file checks, not a claim about what's pictured."""
    try:
        with path.open("rb") as stream:
            data = stream.read(MAX_BYTES + 1)
        if len(data) > MAX_BYTES:
            return None, "file_too_large"
        with Image.open(BytesIO(data), formats=["PNG", "JPEG", "WEBP"]) as image:
            if image.width * image.height > MAX_PIXELS:
                return None, "pixel_limit_exceeded"
            if getattr(image, "n_frames", 1) != 1:
                return None, "not_a_still_image"
            image.load()
        return sha256(data).hexdigest(), None
    except (OSError, ValueError, Image.DecompressionBombError):
        return None, "image_missing_or_unreadable"


def review_candidates(manifest: dict[str, Any], base: Path) -> dict[str, list[dict[str, Any]]]:
    """Return distinct shortlisted, held, and rejected groups; do not mutate files."""
    reference = manifest.get("reference")
    entries = manifest.get("candidates")
    if not isinstance(reference, str) or not reference or not isinstance(entries, list):
        raise ValueError("Manifest requires a reference path and a candidate list.")
    reference_hash, reference_problem = _inspect(base / reference)
    result: dict[str, list[dict[str, Any]]] = {"shortlist": [], "held": [], "rejected": []}
    seen: set[str] = set()
    for entry in entries:
        if not isinstance(entry, dict):
            raise ValueError("Candidate must be an object.")
        candidate_id, path = entry.get("id"), entry.get("path")
        if not isinstance(candidate_id, str) or not candidate_id or candidate_id in seen:
            raise ValueError("Candidate IDs must be non-empty and unique.")
        if not isinstance(path, str) or not path:
            raise ValueError("Each candidate requires an image path.")
        seen.add(candidate_id)
        candidate_hash, problem = _inspect(base / path)
        review = entry.get("review")
        review = review if isinstance(review, dict) else {}
        checks = review.get("checks")
        checks = checks if isinstance(checks, dict) else {}
        bound = bool(
            reference_hash and candidate_hash
            and reference_hash == review.get("reference_sha256")
            and candidate_hash == review.get("candidate_sha256")
        )
        failed = [name for name in CHECKS if checks.get(name) == "fail"] if bound else []
        unconfirmed = [name for name in CHECKS if checks.get(name) != "pass"]
        if problem:
            group, reasons = "rejected", [problem]
        elif failed:
            group, reasons = "rejected", [f"visual_mismatch:{name}" for name in failed]
        elif reference_problem:
            group, reasons = "held", ["reference:" + reference_problem]
        elif not bound:
            group, reasons = "held", ["review_missing_or_for_different_image_bytes"]
        elif unconfirmed:
            group, reasons = "held", [f"visual_unconfirmed:{name}" for name in unconfirmed]
        else:
            group, reasons = "shortlist", []
        result[group].append({
            "id": candidate_id,
            "candidate_sha256": candidate_hash,
            "reference_sha256": reference_hash,
            "reasons": reasons,
        })
    return result
