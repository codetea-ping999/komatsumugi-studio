"""Finds works that go with one work, from tags, origin and prompt words.

Counting only: no model looks at the pictures, and nothing leaves this computer.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from typing import Literal

from core.assets import Asset
from core.favorites import extract_words

RelatedReason = Literal["character", "tag", "take", "words"]

_CHARACTER_PREFIX = "character:"
_CHARACTER_POINTS = 6.0
_TAKE_POINTS = 4.0
_TAG_POINTS = 3.0
# Shared words are scaled by overlap, so they rank below any shared tag.
_WORD_POINTS = 2.5
_MIN_WORD_OVERLAP = 0.2


@dataclass(slots=True)
class RelatedWork:
    asset: Asset
    reason: RelatedReason
    score: float


def _origins(asset: Asset) -> set[str]:
    return {asset.id, *([asset.parent_asset_id] if asset.parent_asset_id else [])}


def find_related_works(
    source: Asset, candidates: Iterable[Asset], *, limit: int = 12
) -> list[RelatedWork]:
    """Rank other works by what they share with ``source``; best and newest first."""

    source_tags = set(source.tags)
    source_words = extract_words(source.prompt)
    source_origins = _origins(source)
    related: list[RelatedWork] = []
    for item in candidates:
        if item.id == source.id:
            continue
        shared = source_tags.intersection(item.tags)
        characters = sum(name.startswith(_CHARACTER_PREFIX) for name in shared)
        others = len(shared) - characters
        same_origin = not source_origins.isdisjoint(_origins(item))
        words = extract_words(item.prompt) if source_words else set()
        overlap = len(source_words & words) / len(source_words | words) if words else 0.0
        if overlap < _MIN_WORD_OVERLAP:
            overlap = 0.0
        score = (
            characters * _CHARACTER_POINTS
            + others * _TAG_POINTS
            + same_origin * _TAKE_POINTS
            + overlap * _WORD_POINTS
        )
        if not score:
            continue
        reason: RelatedReason = (
            "character" if characters
            else "take" if same_origin
            else "tag" if others
            else "words"
        )
        related.append(RelatedWork(asset=item, reason=reason, score=score))
    related.sort(key=lambda row: (row.score, row.asset.created_at, row.asset.id), reverse=True)
    return related[:limit]


__all__ = ["RelatedReason", "RelatedWork", "find_related_works"]
