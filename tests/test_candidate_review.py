from PIL import Image

from core.quality.candidate_review import CHECKS, review_candidates


def _image(path, color):
    Image.new("RGB", (20, 20), color).save(path)


def _entry(case_id):
    return {"id": case_id, "path": f"{case_id}.png"}


def test_shortlist_requires_confirmed_visual_checks_on_exact_image_pair(tmp_path):
    _image(tmp_path / "ref.png", "navy")
    for i, cid in enumerate(("pass", "fail", "unknown", "stale"), 1):
        _image(tmp_path / f"{cid}.png", (i, 100, 0))
    manifest = {"reference": "ref.png", "candidates": [_entry(cid) for cid in ("pass", "fail", "unknown", "stale")]}
    first = review_candidates(manifest, tmp_path)
    assert not first["shortlist"]
    assert len(first["held"]) == 4

    for entry, initial in zip(manifest["candidates"], first["held"], strict=True):
        entry["review"] = {
            "candidate_sha256": initial["candidate_sha256"],
            "reference_sha256": initial["reference_sha256"],
            "checks": dict.fromkeys(CHECKS, "pass"),
        }
    manifest["candidates"][1]["review"]["checks"]["hair"] = "fail"
    manifest["candidates"][2]["review"]["checks"]["eyes"] = "unknown"
    _image(tmp_path / "stale.png", "white")
    result = review_candidates(manifest, tmp_path)
    assert [row["id"] for row in result["shortlist"]] == ["pass"]
    assert [(row["id"], row["reasons"]) for row in result["rejected"]] == [("fail", ["visual_mismatch:hair"])]
    assert [(row["id"], row["reasons"]) for row in result["held"]] == [
        ("unknown", ["visual_unconfirmed:eyes"]),
        ("stale", ["review_missing_or_for_different_image_bytes"]),
    ]


def test_corrupt_output_is_rejected_missing_reference_is_held(tmp_path):
    (tmp_path / "broken.png").write_bytes(b"not an image")
    _image(tmp_path / "good.png", "pink")
    result = review_candidates(
        {"reference": "missing.png", "candidates": [_entry("broken"), _entry("good")]}, tmp_path
    )
    assert result["shortlist"] == []
    assert result["rejected"][0]["reasons"] == ["image_missing_or_unreadable"]
    assert result["held"][0]["reasons"] == ["reference:image_missing_or_unreadable"]
