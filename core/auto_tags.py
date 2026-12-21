"""Deterministic auto-tag rules for library assets.

Rules are stored as JSON beside the asset files (``data/auto_tag_rules.json``
by default) and are applied add-only: they never remove or overwrite tags a
user typed. Which rule added a tag is recorded in
``asset.metadata["auto_tag_sources"]`` (tag -> rule id).
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from core.storage.json_files import write_json_atomic

AUTO_TAG_RULES_FILENAME = "auto_tag_rules.json"
MAX_RULE_MATCH_LENGTH = 200
MAX_RULE_TEMPLATE_LENGTH = 80
MAX_RULE_NAME_LENGTH = 80


class AutoTagRule(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    name: str = Field(min_length=1, max_length=MAX_RULE_NAME_LENGTH)
    enabled: bool = True
    field: Literal["media_type", "model_id", "project_id", "prompt_contains"]
    match: str = Field(default="", max_length=MAX_RULE_MATCH_LENGTH)
    tag_template: str = Field(min_length=1, max_length=MAX_RULE_TEMPLATE_LENGTH)

    @field_validator("name", "match", "tag_template")
    @classmethod
    def _strip(cls, value: str) -> str:
        return value.strip()

    @field_validator("tag_template")
    @classmethod
    def _validate_template(cls, value: str) -> str:
        if not value:
            raise ValueError("tag_template must not be blank")
        return value


def load_auto_tag_rules(path: Path) -> list[AutoTagRule]:
    """Read rules, treating a missing or unreadable file as "no rules"."""

    if not path.exists():
        return []
    try:
        raw = path.read_text(encoding="utf-8")
        import json

        payload = json.loads(raw)
    except (OSError, ValueError):
        return []
    entries = payload.get("rules") if isinstance(payload, dict) else None
    if not isinstance(entries, list):
        return []
    rules: list[AutoTagRule] = []
    for entry in entries:
        try:
            rules.append(AutoTagRule.model_validate(entry))
        except ValidationError:
            continue
    return rules


def save_auto_tag_rules(path: Path, rules: list[AutoTagRule]) -> None:
    write_json_atomic(
        path,
        {
            "version": 1,
            "rules": [rule.model_dump(mode="json") for rule in rules],
        },
    )


def _matches(rule: AutoTagRule, asset: Any) -> str | None:
    if rule.field == "prompt_contains":
        needle = rule.match.strip()
        this_prompt = getattr(asset, "prompt", "") or ""
        if not needle or needle.casefold() not in this_prompt.casefold():
            return None
        return needle
    actual = getattr(asset, rule.field, None)
    if not isinstance(actual, str) or not actual.strip():
        return None
    if rule.match and actual.casefold() != rule.match.casefold():
        return None
    return actual


def rule_tag_for_asset(rule: AutoTagRule, asset: Any) -> str | None:
    value = _matches(rule, asset)
    if value is None:
        return None
    tag = rule.tag_template.replace("{value}", value).strip()
    if not tag or len(tag) > 80:
        return None
    if tag in {"character:", "category:"}:
        return None
    return tag


def plan_auto_tags(
    asset: Any,
    rules: list[AutoTagRule],
) -> tuple[list[str], dict[str, Any], list[str]]:
    """Return ``(new_tags, new_metadata, added_tags)`` without mutating.

    Existing tags are preserved in order. New tags are appended in rule order
    and stop once the 32-tag per-asset limit is reached. Disabled rules and
    rules that do not match add nothing; existing tags are never removed.
    """

    tags = list(getattr(asset, "tags", []) or [])
    metadata = dict(getattr(asset, "metadata", {}) or {})
    raw_sources = metadata.get("auto_tag_sources")
    sources: dict[str, str] = {}
    if isinstance(raw_sources, dict):
        for key, value in raw_sources.items():
            if isinstance(key, str) and isinstance(value, str):
                sources[key] = value
    existing = set(tags)
    added: list[str] = []
    for rule in rules:
        if not rule.enabled:
            continue
        tag = rule_tag_for_asset(rule, asset)
        if tag is None:
            continue
        if tag not in existing:
            if len(tags) >= 32:
                continue
            tags.append(tag)
            existing.add(tag)
            added.append(tag)
            # Keep the first rule that owns an auto-added tag, even if
            # another rule later matches the same tag.
            sources.setdefault(tag, rule.id)
    if sources:
        metadata["auto_tag_sources"] = sources
    elif "auto_tag_sources" in metadata:
        metadata.pop("auto_tag_sources", None)
    return tags, metadata, added


__all__ = [
    "AUTO_TAG_RULES_FILENAME",
    "AutoTagRule",
    "load_auto_tag_rules",
    "plan_auto_tags",
    "rule_tag_for_asset",
    "save_auto_tag_rules",
]
