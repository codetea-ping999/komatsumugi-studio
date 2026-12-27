"""MusicGen must switch oneDNN off on a Mac CPU, where its LSTM fails (torch 2.16)."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from core.models.loader import TransformersMusicgenLoader, TransformersMusicgenMelodyLoader


@pytest.mark.parametrize(
    ("loader", "model_class", "processor_class"),
    [
        (TransformersMusicgenLoader(), "MusicgenForConditionalGeneration", "AutoProcessor"),
        (
            TransformersMusicgenMelodyLoader(),
            "MusicgenMelodyForConditionalGeneration",
            "MusicgenMelodyProcessor",
        ),
    ],
)
@pytest.mark.parametrize(
    ("platform", "device", "disabled"),
    [("darwin", "cpu", True), ("darwin", "mps", False), ("linux", "cpu", False)],
)
def test_onednn_is_disabled_only_on_macos_cpu(
    monkeypatch, loader, model_class, processor_class, platform, device, disabled
) -> None:
    torch = pytest.importorskip("torch")
    transformers = pytest.importorskip("transformers")
    manifest = SimpleNamespace(
        id="musicgen",
        display_name="MusicGen",
        runtime="transformers",
        provider="local",
        remote_ref=None,
        dtype="float32",
        default_params={},
    )
    model = MagicMock()
    model.config.audio_encoder.sampling_rate = 32000
    model.config.audio_encoder.frame_rate = 50
    monkeypatch.setenv("DEVICE", device)
    # Replace the loader's own reference: other libraries read sys.platform on import.
    monkeypatch.setattr("core.models.loader.sys", SimpleNamespace(platform=platform))

    with (
        patch.object(getattr(transformers, model_class), "from_pretrained", return_value=model),
        patch.object(getattr(transformers, processor_class), "from_pretrained"),
        patch.object(type(loader), "_resolve_local_path", return_value="/unused"),
        patch.object(torch.backends.mkldnn, "set_flags") as set_flags,
    ):
        loader.load(manifest)

    assert set_flags.called is disabled
    if disabled:
        set_flags.assert_called_once_with(False)
