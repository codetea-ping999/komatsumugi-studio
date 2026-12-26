"""Retro game sound effects synthesized with numpy: no weights, no downloads.

Each effect is a small recipe (waveform, pitch sweep, envelope) whose numbers are
drawn from a seeded range, so the same effect and seed always give the same WAV
and a different seed gives another take of the same kind of sound.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import secrets
from typing import TYPE_CHECKING, Any
from uuid import uuid4
import wave

import numpy as np

from core.audio import normalize_peak
from core.jobs.context import GenerationCancelled
from core.models import ModelService
from core.schemas import GenerationRequest, GenerationResult
from generators.base import BaseGenerator
from generators.common import safe_is_cancelled

from .generator import _extract_lineage_metadata

if TYPE_CHECKING:
    from core.jobs.context import GenerationContext

SOUND_EFFECT_TASK_TYPE = "text-to-sound-effect"
SOUND_EFFECTS: tuple[str, ...] = (
    "coin",
    "jump",
    "laser",
    "explosion",
    "hit",
    "power_up",
    "select",
    "error",
)
SAMPLE_RATE = 44_100
#: Synthesized at this multiple and averaged down, which tames square-wave aliasing.
_OVERSAMPLE = 4
_PEAK_DB = -3.0
#: Shortest ramp at either end; anything sharper is heard as a click.
_MIN_RAMP_SECONDS = 0.002
_MIN_FREQUENCY_HZ = 20.0
_MAX_FREQUENCY_HZ = 12_000.0
_MAX_RANDOM_SEED = 2**31
_CANCELLATION_POLL_SECONDS = 0.1


@dataclass(frozen=True, slots=True)
class _Recipe:
    waveform: str
    frequency: float
    sustain: float
    decay: float
    #: Pitch sweep in octaves per second; negative falls.
    sweep: float = 0.0
    #: Pitch multipliers played one after another, each for ``step_seconds``.
    steps: tuple[float, ...] = (1.0,)
    step_seconds: float = 0.0
    attack: float = _MIN_RAMP_SECONDS
    duty: float = 0.5
    #: Extra level at the start of the sustain, for a harder hit.
    punch: float = 0.0


def _recipe(effect: str, rng: np.random.Generator) -> _Recipe:
    def between(low: float, high: float) -> float:
        return float(rng.uniform(low, high))

    if effect == "coin":
        return _Recipe(
            "square",
            frequency=between(850, 1150),
            steps=(1.0, between(1.3, 1.55)),
            step_seconds=between(0.05, 0.09),
            sustain=between(0.1, 0.16),
            decay=between(0.2, 0.4),
            punch=between(0.2, 0.5),
        )
    if effect == "jump":
        return _Recipe(
            "square",
            frequency=between(240, 380),
            sweep=between(3.0, 5.5),
            sustain=between(0.08, 0.16),
            decay=between(0.12, 0.22),
            duty=between(0.25, 0.5),
        )
    if effect == "laser":
        return _Recipe(
            "saw" if rng.random() < 0.5 else "square",
            frequency=between(1400, 2600),
            sweep=-between(9.0, 16.0),
            sustain=between(0.08, 0.16),
            decay=between(0.08, 0.18),
            duty=between(0.2, 0.5),
            punch=between(0.0, 0.3),
        )
    if effect == "explosion":
        return _Recipe(
            "noise",
            frequency=between(350, 800),
            sweep=-between(1.5, 3.5),
            sustain=between(0.15, 0.3),
            decay=between(0.5, 0.9),
            punch=between(0.4, 0.8),
        )
    if effect == "hit":
        return _Recipe(
            "noise" if rng.random() < 0.5 else "saw",
            frequency=between(500, 1100),
            sweep=-between(8.0, 14.0),
            sustain=between(0.03, 0.07),
            decay=between(0.1, 0.2),
            punch=between(0.3, 0.6),
        )
    if effect == "power_up":
        return _Recipe(
            "square",
            frequency=between(330, 520),
            steps=(1.0, 1.25, 1.5, 2.0),
            step_seconds=between(0.07, 0.11),
            sustain=between(0.35, 0.45),
            decay=between(0.2, 0.4),
            duty=between(0.25, 0.5),
        )
    if effect == "select":
        return _Recipe(
            "square" if rng.random() < 0.5 else "sine",
            frequency=between(600, 1300),
            sustain=between(0.03, 0.06),
            decay=between(0.04, 0.09),
        )
    if effect == "error":
        return _Recipe(
            "square",
            frequency=between(150, 220),
            steps=(1.0, between(0.7, 0.8)),
            step_seconds=between(0.11, 0.15),
            sustain=between(0.26, 0.34),
            decay=between(0.06, 0.12),
        )
    raise ValueError(f"effect must be one of {', '.join(SOUND_EFFECTS)}.")


def synthesize_sound_effect(effect: str, seed: int) -> np.ndarray:
    """Mono float32 samples at ``SAMPLE_RATE`` for one take of ``effect``."""

    # The sign is part of the entropy so that -1 and 1 are different takes.
    rng = np.random.default_rng([abs(seed), int(seed < 0)])
    recipe = _recipe(effect, rng)
    rate = SAMPLE_RATE * _OVERSAMPLE
    length = int((recipe.attack + recipe.sustain + recipe.decay) * SAMPLE_RATE) * _OVERSAMPLE
    time = np.arange(length) / rate

    frequency = recipe.frequency * np.exp2(recipe.sweep * time)
    if len(recipe.steps) > 1:
        step = np.minimum((time / recipe.step_seconds).astype(int), len(recipe.steps) - 1)
        frequency = frequency * np.asarray(recipe.steps)[step]
    phase = np.cumsum(np.clip(frequency, _MIN_FREQUENCY_HZ, _MAX_FREQUENCY_HZ)) / rate

    if recipe.waveform == "noise":
        # New random level several times per cycle, so the sweep also darkens it.
        held = (phase * 8).astype(int)
        samples = rng.uniform(-1.0, 1.0, int(held[-1]) + 1)[held]
    elif recipe.waveform == "saw":
        samples = 2.0 * (phase % 1.0) - 1.0
    elif recipe.waveform == "sine":
        samples = np.sin(2.0 * np.pi * phase)
    else:
        samples = np.where(phase % 1.0 < recipe.duty, 1.0, -1.0)
        samples = samples - samples.mean()

    attack_end = recipe.attack
    decay_start = recipe.attack + recipe.sustain
    envelope = np.interp(
        time,
        [0.0, attack_end, decay_start, decay_start + recipe.decay],
        [0.0, 1.0 + recipe.punch, 1.0, 0.0],
    )
    # Squaring only the tail makes it fade like a struck sound, not a ramp.
    envelope = np.where(time > decay_start, envelope**2, envelope)
    mixed = (samples * envelope).reshape(-1, _OVERSAMPLE).mean(axis=1).astype(np.float32)
    mixed, _ = normalize_peak(mixed, target_peak_db=_PEAK_DB)
    return mixed


def _validated_effect(value: Any) -> str:
    if not isinstance(value, str) or value not in SOUND_EFFECTS:
        raise ValueError(f"effect must be one of {', '.join(SOUND_EFFECTS)}.")
    return value


class SoundEffectGenerator(BaseGenerator):
    """Write one short retro sound effect as a WAV file."""

    def __init__(
        self,
        model_service: ModelService,
        output_dir: str | Path = "outputs/audio",
        *,
        task_type: str = SOUND_EFFECT_TASK_TYPE,
    ) -> None:
        self.output_dir = Path(output_dir)
        self.model_service = model_service
        self.task_type = task_type

    def validate_request(self, request: GenerationRequest) -> None:
        if request.media_type != "audio":
            raise ValueError("SoundEffectGenerator only supports audio requests.")
        if request.output_format and request.output_format.lower() != "wav":
            raise ValueError("Sound effects support wav output only.")
        if "effect" in request.params:
            _validated_effect(request.params["effect"])

    def prepare(self, request: GenerationRequest) -> None:
        self.output_dir.mkdir(parents=True, exist_ok=True)

    def generate(
        self,
        request: GenerationRequest,
        context: "GenerationContext | None" = None,
    ) -> GenerationResult:
        requested_model_id = request.model_id.strip() or None
        # The runtime only describes defaults, so the lease ends before any
        # synthesis or file I/O; see Model3DGenerator for the same shape.
        with self._acquire_runtime(requested_model_id, context) as handle:
            manifest = handle.manifest
            runtime_obj = handle.runtime
            cancelled, probe_error = safe_is_cancelled(context)
        if probe_error is not None:
            raise probe_error
        if cancelled:
            raise GenerationCancelled()
        if not (isinstance(runtime_obj, dict) and runtime_obj.get("procedural_sound_effect")):
            raise ValueError(
                f"Audio model {manifest.public_model_id!r} has no runtime this generator can drive."
            )

        params: dict[str, Any] = {**manifest.default_params, **request.params}
        effect = _validated_effect(params.get("effect"))
        # Recorded even when the caller left it out, so any take can be remade.
        seed = request.seed if request.seed is not None else secrets.randbelow(_MAX_RANDOM_SEED)
        samples = synthesize_sound_effect(effect, seed)

        output_id = uuid4().hex
        output_path = self.output_dir / f"{output_id}.wav"
        try:
            with wave.open(str(output_path), "wb") as wav_file:
                wav_file.setnchannels(1)
                wav_file.setsampwidth(2)
                wav_file.setframerate(SAMPLE_RATE)
                wav_file.writeframes((samples * 32_767).astype("<i2").tobytes())
        except BaseException:
            output_path.unlink(missing_ok=True)
            raise

        # No quality_report: the audio heuristic scores music-length clips and
        # would mark every effect down for being short.
        return GenerationResult(
            job_id=output_id,
            status="succeeded",
            outputs=[str(output_path)],
            previews=[],
            metadata={
                "stub": False,
                "generator": self.__class__.__name__,
                "media_type": request.media_type,
                "task_type": self.task_type,
                "prompt": request.prompt,
                "requested_model_id": requested_model_id,
                "model_id": manifest.public_model_id,
                "manifest_id": manifest.id,
                "model_display_name": manifest.display_name,
                "model_runtime": manifest.runtime,
                "model_provider": manifest.provider,
                "loader": manifest.loader,
                "output_format": "wav",
                "default_params": dict(manifest.default_params),
                "params": {**params, "effect": effect},
                "effect": effect,
                "seed": seed,
                "sample_rate": SAMPLE_RATE,
                "channels": 1,
                "duration_seconds_generated": samples.size / SAMPLE_RATE,
                **_extract_lineage_metadata(request.params),
            },
            error_message=None,
        )

    def _acquire_runtime(self, model_id: str | None, context: "GenerationContext | None") -> Any:
        if context is None:
            return self.model_service.acquire_runtime(
                model_id, media_type="audio", task_type=self.task_type
            )
        return self.model_service.acquire_runtime(
            model_id,
            media_type="audio",
            task_type=self.task_type,
            wait_checkpoint=context.raise_if_cancelled,
            poll_interval=_CANCELLATION_POLL_SECONDS,
        )

    def cleanup(self, request: GenerationRequest) -> None:
        return None


__all__ = [
    "SAMPLE_RATE",
    "SOUND_EFFECTS",
    "SOUND_EFFECT_TASK_TYPE",
    "SoundEffectGenerator",
    "synthesize_sound_effect",
]
