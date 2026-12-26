"""Tell which base model a LoRA file was trained for, from its header alone."""

from __future__ import annotations

from functools import lru_cache
import json
from pathlib import Path

_MAX_HEADER_BYTES = 100 << 20
# Width of the text features each Stable Diffusion generation cross-attends to.
_BASE_BY_TEXT_WIDTH = {768: "SD 1.5", 1024: "SD 2", 2048: "SDXL"}
_INPUT_WEIGHTS = ("lora_down.weight", "lora_A.weight", "lora.down.weight")
_FLUX_BLOCKS = ("double_blocks", "single_blocks", "single_transformer_blocks")


def lora_base_model(path: Path) -> str | None:
    """Return "SD 1.5", "SD 2", "SDXL" or "FLUX"; None when the file does not say.

    None means "unknown", not "incompatible": folders, pickled files and less
    common LoRA formats must stay usable.
    """

    if path.suffix.lower() != ".safetensors":
        return None
    try:
        stat = path.stat()
        return _read_base_model(path, stat.st_mtime_ns, stat.st_size)
    except (OSError, ValueError, KeyError, TypeError, AttributeError, IndexError):
        return None


@lru_cache(maxsize=1024)
def _read_base_model(path: Path, _mtime_ns: int, size: int) -> str | None:
    with path.open("rb") as stream:
        length = int.from_bytes(stream.read(8), "little")
        if not 0 < length <= min(_MAX_HEADER_BYTES, size - 8):
            return None
        header = json.loads(stream.read(length))
    for name, tensor in header.items():
        if any(block in name for block in _FLUX_BLOCKS):
            return "FLUX"
        if "attn2" in name and "to_k" in name and name.endswith(_INPUT_WEIGHTS):
            # Linear weights are (rank, width); some tools add two size-1 axes.
            return _BASE_BY_TEXT_WIDTH.get(tensor["shape"][1])
    return None


__all__ = ["lora_base_model"]
