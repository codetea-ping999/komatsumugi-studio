"""Suggest one more take on a finished image: another camera angle and light."""

from __future__ import annotations

import secrets
from typing import Callable

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from core.models.text_runtimes import extract_json_object

from .framing import strip_framing
from .local_llm import LocalLlmError
from .organizer import Ask

# Worded without a subject, so they suit a teapot as well as a portrait. Naming a
# light source draws it: "window light" put a building into a seascape (SDXL).
LOOKS: dict[str, str] = {
    "twilight": "three-quarter view, cinematic rim lighting, deep blue twilight",
    "morning": "high angle view, diagonal composition, soft morning light",
    "backlight": "low angle view, dramatic golden backlight",
    "sidelight": "asymmetrical framing, soft diffused side light, gentle shadows",
}
_MAX_RAISED_LORA_SCALE = 1.2


class VariationPlan(BaseModel):
    model_config = ConfigDict(extra="forbid")

    look: str
    prompt: str
    # None when the image was made without a LoRA.
    lora_scale: float | None = None
    # Whether the language model chose this, rather than a random pick.
    used_helper: bool = False


class _Choice(BaseModel):
    model_config = ConfigDict(extra="ignore")

    look: str
    strength: float = Field(default=1.0, ge=0.9, le=1.1)


def _ask_for_choice(ask: Ask, prompt: str, looks: dict[str, str], has_lora: bool) -> _Choice | None:
    options = "\n".join(f"- {name}: {text}" for name, text in looks.items())
    system = (
        "You pick a fresh camera angle and light for a new version of an image. "
        'Return only JSON: {"look": one option name, "strength": a number from 0.9 to 1.1}. '
        "strength scales the style model; 1.0 keeps the likeness.\n"
        f"Options:\n{options}"
    )
    try:
        choice = _Choice.model_validate(
            extract_json_object(
                ask(system, f"Style model in use: {has_lora}\nImage: {prompt[:1500]}")
            )
        )
    except (LocalLlmError, ValidationError, ValueError):
        return None
    return choice if choice.look in looks else None


def plan_variation(
    prompt: str,
    *,
    lora_scale: float | None = None,
    avoid: str | None = None,
    ask: Ask | None = None,
    pick: Callable[[list[str]], str] = secrets.choice,
) -> VariationPlan:
    """Return the next take; without ``ask``, or when it fails, the look is picked at random.

    ``avoid`` is the look just shown. A look already in the prompt is replaced,
    so taking a variation of a variation does not pile them up.
    """

    base = prompt.strip()
    current = {name for name, text in LOOKS.items() if text in base}
    for name in current:
        text = LOOKS[name]
        base = base.replace(f"{text}, ", "").removesuffix(f", {text}").replace(text, "")
    # "from below" and "high angle view" would contradict each other.
    base = strip_framing(base, ["angle"]).strip(" ,")
    looks = {name: text for name, text in LOOKS.items() if name != avoid and name not in current}

    choice = _ask_for_choice(ask, base, looks, lora_scale is not None) if ask else None
    look = choice.look if choice else pick(list(looks))
    if choice and lora_scale is not None:
        ceiling = max(lora_scale, _MAX_RAISED_LORA_SCALE)
        lora_scale = round(min(lora_scale * choice.strength, ceiling), 2)
    return VariationPlan(
        look=look,
        # In front, where CLIP's length limit cannot cut it off.
        prompt=", ".join(part for part in (looks[look], base) if part),
        lora_scale=lora_scale,
        used_helper=choice is not None,
    )


__all__ = ["LOOKS", "VariationPlan", "plan_variation"]
