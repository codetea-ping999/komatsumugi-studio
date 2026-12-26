"""Built-in runtimes that use no AI model must carry the tag the web UI labels them by."""

import json
from pathlib import Path

MANIFESTS = Path(__file__).resolve().parents[1] / "models" / "manifests"
PLACEHOLDER_IDS = {
    "procedural-mesh-local",
    "retro-sound-effects-local",
    "storyboard-local",
    "template-writer-local",
}


def test_only_the_placeholder_runtimes_are_tagged_no_weights() -> None:
    tagged = {
        manifest["id"]
        for manifest in (json.loads(path.read_text()) for path in MANIFESTS.rglob("*.json"))
        if "no-weights" in manifest.get("tags", [])
    }
    assert tagged == PLACEHOLDER_IDS
