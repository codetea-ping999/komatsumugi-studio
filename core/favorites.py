"""What a person's favorite works have in common: models, words and prompts.

Counting only: nothing is learned, sent anywhere, or fed into quality scores.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass, field
import re

from core.assets import Asset

_LORA_TAG = re.compile(r"<[^<>]*>")
_WEIGHT = re.compile(r":\s*\d+(?:\.\d+)?(?=\s*\))")
_BRACKETS = re.compile(r"[()\[\]{}「」『』（）【】\"]")
_PHRASE_BREAK = re.compile(r"[,、，。．;；!！?？\n|・]|\.(?=\s|$)|:(?=\s)")
_JAPANESE = re.compile(r"[ぁ-んァ-ヶ一-龯々]")
# A kanji run with its okurigana (stopping at particles), or a katakana run.
_JAPANESE_WORD = re.compile(
    r"[一-龯々]+(?:(?![のをにがはでとへもや])[ぁ-ん])*|[ァ-ヴー]{2,}|[A-Za-z][A-Za-z0-9'-]{2,}"
)
_ENGLISH_WORD = re.compile(r"[A-Za-z][A-Za-z0-9'-]{2,}")
_ENGLISH_STOPWORDS = frozenset(
    "about above and are around behind below beside between but for from has have her his into its"
    " near not off onto over that the their them then there these they this through under upon"
    " very was were when where which while who with within without your".split()
)
_MAX_TAG_WORDS = 3
_MAX_WORD_LENGTH = 40


@dataclass(slots=True)
class FavoriteCount:
    """How often something appears in favorites, out of every work that used it."""

    name: str
    favorites: int
    works: int


@dataclass(slots=True)
class FavoriteInsights:
    favorite_total: int = 0
    work_total: int = 0
    models: list[FavoriteCount] = field(default_factory=list)
    words: list[FavoriteCount] = field(default_factory=list)
    prompts: list[Asset] = field(default_factory=list)


def extract_words(prompt: str) -> set[str]:
    """Split a prompt into the short words and tags people reuse."""

    text = _BRACKETS.sub(" ", _WEIGHT.sub(" ", _LORA_TAG.sub(" ", prompt)))
    words: set[str] = set()
    for raw_phrase in _PHRASE_BREAK.split(text):
        phrase = " ".join(raw_phrase.split()).lower()
        if not phrase:
            continue
        if _JAPANESE.search(phrase):
            found = [word for word in _JAPANESE_WORD.findall(phrase) if len(word) > 1]
        elif len(phrase.split()) <= _MAX_TAG_WORDS:
            found = [phrase] if len(phrase) > 2 else []
        else:
            found = [
                word for word in _ENGLISH_WORD.findall(phrase) if word not in _ENGLISH_STOPWORDS
            ]
        words.update(word for word in found if len(word) <= _MAX_WORD_LENGTH)
    return words


def _is_speech(asset: Asset) -> bool:
    return asset.metadata.get("task_type") == "text-to-speech"


def _model_of(asset: Asset) -> str:
    """The model that actually ran; the request may have left it to the default."""

    model_id = asset.metadata.get("model_id")
    return model_id if isinstance(model_id, str) and model_id else asset.model_id


def _prompt_key(asset: Asset) -> str:
    return " ".join(asset.prompt.lower().split())


def summarize_favorites(
    assets: Iterable[Asset],
    *,
    model_limit: int = 5,
    word_limit: int = 12,
    prompt_limit: int = 8,
) -> FavoriteInsights:
    works = sorted(assets, key=lambda item: (item.created_at, item.id), reverse=True)
    favorites = [item for item in works if item.favorite]

    def ranked(liked: Counter[str], used: Counter[str], limit: int) -> list[FavoriteCount]:
        rows = [FavoriteCount(name, count, used[name]) for name, count in liked.items()]
        rows.sort(key=lambda row: (-row.favorites, -row.favorites / row.works, row.name))
        return rows[:limit]

    models = ranked(
        Counter(name for item in favorites if (name := _model_of(item))),
        Counter(_model_of(item) for item in works),
        model_limit,
    )

    # Several takes of one prompt count once, so one batch cannot fill the list.
    # What a speech model reads aloud is a script, not a description of a work.
    prompts: dict[str, Asset] = {}
    liked_keys: set[str] = set()
    for item in works:
        key = _prompt_key(item)
        if not key or _is_speech(item):
            continue
        if item.favorite and key not in liked_keys:
            liked_keys.add(key)
            prompts[key] = item
        else:
            prompts.setdefault(key, item)
    used_words: Counter[str] = Counter()
    liked_words: Counter[str] = Counter()
    for key, item in prompts.items():
        found = extract_words(item.prompt)
        used_words.update(found)
        if key in liked_keys:
            liked_words.update(found)
    # A word in one favorite is a coincidence. A word that is no more common in
    # favorites than elsewhere ("masterpiece" in every prompt) says nothing.
    unliked = len(prompts) - len(liked_keys)
    telling = Counter(
        {
            word: count
            for word, count in liked_words.items()
            if count >= 2
            and (
                not unliked
                or count / len(liked_keys) > (used_words[word] - count) / unliked
            )
        }
    )
    return FavoriteInsights(
        favorite_total=len(favorites),
        work_total=len(works),
        models=models,
        words=ranked(telling, used_words, word_limit),
        prompts=[prompts[key] for key in prompts if key in liked_keys][:prompt_limit],
    )


__all__ = ["FavoriteCount", "FavoriteInsights", "extract_words", "summarize_favorites"]
