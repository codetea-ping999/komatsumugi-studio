"""Framing choices for a still image, and the English phrases they stand for.

This is the only table that turns a choice such as "full body" into prompt
words. It needs no model, so the framing controls work with nothing installed.
Each choice has a wording for models trained on captions (SDXL, SSD-1B, FLUX)
and one for models trained on tag lists (the anime checkpoint).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable, Mapping


@dataclass(frozen=True)
class FramingChoice:
    caption: str
    tags: str
    negative: str = ""


FRAMING_CHOICES: dict[str, dict[str, FramingChoice]] = {
    "people": {
        "none": FramingChoice("no people", "no humans", "people, person, crowd"),
        "one": FramingChoice("one person alone", "solo", "multiple people, crowd"),
        "two": FramingChoice("two people together", "two people", "crowd, extra person"),
    },
    "shot": {
        "face": FramingChoice("extreme close-up shot of the face", "close-up, face focus"),
        "bust": FramingChoice("head and shoulders shot", "portrait, upper body"),
        "waist": FramingChoice("medium shot from the waist up", "cowboy shot"),
        "full": FramingChoice(
            "full body shot, head to feet in frame",
            "full body",
            "cropped, out of frame, cut off feet",
        ),
        "wide": FramingChoice(
            "wide shot, small subject in a large environment",
            "wide shot, scenery",
            "close-up, cropped",
        ),
    },
    "angle": {
        "eye": FramingChoice("eye-level view", "straight-on"),
        "low": FramingChoice("low angle view from below", "from below"),
        "high": FramingChoice("high angle view from above", "from above"),
        "overhead": FramingChoice("top-down overhead view", "from directly above"),
        "side": FramingChoice("side view in profile", "from side, profile"),
        "back": FramingChoice("seen from behind", "from behind"),
    },
    "placement": {
        "center": FramingChoice("centered symmetrical composition", "centered, symmetry"),
        "left": FramingChoice(
            "subject on the left third, empty space on the right",
            "subject on left, negative space",
        ),
        "right": FramingChoice(
            "subject on the right third, empty space on the left",
            "subject on right, negative space",
        ),
    },
}


def framing_phrases(framing: Mapping[str, str], *, tag_style: bool) -> tuple[list[str], list[str]]:
    """Return the (positive, negative) phrases for the chosen framing.

    Raises ``ValueError`` for an unknown axis or choice.
    """

    unknown = sorted(set(framing) - set(FRAMING_CHOICES))
    if unknown:
        raise ValueError(f"Unknown framing: {', '.join(unknown)}")

    positive: list[str] = []
    negative: list[str] = []
    for axis, choices in FRAMING_CHOICES.items():
        value = framing.get(axis, "")
        if not value:
            continue
        choice = choices.get(value)
        if choice is None:
            raise ValueError(f"Unknown {axis} framing: {value!r}")
        positive.append(choice.tags if tag_style else choice.caption)
        if choice.negative:
            negative.append(choice.negative)
    return positive, negative


def _split(text: str) -> list[str]:
    return [part.strip() for part in text.replace("、", ",").split(",") if part.strip()]


def _known_phrases(axes: Iterable[str], *, negative: bool) -> set[str]:
    wordings = [
        wording
        for axis in axes
        for choice in FRAMING_CHOICES[axis].values()
        for wording in ((choice.negative,) if negative else (choice.caption, choice.tags))
    ]
    return {part.lower() for wording in wordings for part in _split(wording)}


def strip_framing(text: str, axes: Iterable[str], *, negative: bool = False) -> str:
    """Remove phrases added earlier for these axes, so choices replace each other.

    Only the axes being set again are touched: "solo" typed by hand must survive
    a change of camera angle.
    """

    known = _known_phrases(axes, negative=negative)
    parts = _split(text)
    kept = [part for part in parts if part.lower() not in known]
    # Leave text this table never touched exactly as it was written.
    return text.strip() if len(kept) == len(parts) else ", ".join(kept)


def join_unique(*fragments: str) -> str:
    """Join comma-separated fragments, dropping repeats and keeping the order."""

    seen: set[str] = set()
    parts: list[str] = []
    for fragment in fragments:
        for part in fragment.split(","):
            cleaned = part.strip().rstrip(".。").strip()
            if cleaned and cleaned.lower() not in seen:
                seen.add(cleaned.lower())
                parts.append(cleaned)
    return ", ".join(parts)


__all__ = [
    "FRAMING_CHOICES",
    "FramingChoice",
    "framing_phrases",
    "join_unique",
    "strip_framing",
]
