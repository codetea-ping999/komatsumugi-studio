"""Shared validation, normalization and display-name matching for gallery tags."""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

MAX_TAGS_PER_ASSET = 32
MAX_TAG_LENGTH = 80

TagStr = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_TAG_LENGTH),
]


AssetIdStr = Annotated[
    str,
    StringConstraints(strip_whitespace=True, pattern=r"^[A-Za-z0-9_-]{1,200}$"),
]


class UpdateGalleryTags(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tags: list[TagStr] = Field(max_length=MAX_TAGS_PER_ASSET)


class BulkUpdateGalleryTags(BaseModel):
    model_config = ConfigDict(extra="forbid")
    asset_ids: list[AssetIdStr] = Field(min_length=1, max_length=200)
    add: list[TagStr] = Field(default_factory=list, max_length=MAX_TAGS_PER_ASSET)
    remove: list[TagStr] = Field(default_factory=list, max_length=MAX_TAGS_PER_ASSET)
    mode: Literal["add_remove", "replace", "clear"] = "add_remove"

    @model_validator(mode="after")
    def _validate_mode(self) -> "BulkUpdateGalleryTags":
        if self.mode == "add_remove" and not self.add and not self.remove:
            raise ValueError("add or remove must contain at least one tag")
        if self.mode == "replace" and not self.add:
            raise ValueError("replace mode requires at least one tag in add")
        if self.mode == "replace" and self.remove:
            raise ValueError("replace mode does not accept remove")
        if self.mode == "clear" and (self.add or self.remove):
            raise ValueError("clear mode does not accept add or remove")
        return self


class TagRenameRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    old_tag: TagStr
    new_tag: TagStr
    dry_run: bool = False


class TagMergeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_tags: list[TagStr] = Field(min_length=1, max_length=MAX_TAGS_PER_ASSET)
    target_tag: TagStr
    dry_run: bool = False


class TagDeleteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tags: list[TagStr] = Field(min_length=1, max_length=MAX_TAGS_PER_ASSET)
    dry_run: bool = False


class TagOperationResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["bulk", "rename", "merge", "delete"]
    dry_run: bool = False
    affected_count: int = Field(ge=0)
    updated_count: int = Field(ge=0)
    affected_asset_ids: list[str] = Field(default_factory=list)


def tag_group(tag: str) -> str:
    if tag.startswith("character:"):
        return "character"
    if tag.startswith("category:"):
        return "category"
    return "free"


def validate_tag_name(tag: str) -> str:
    """Validate a single normalized tag; raise ``ValueError`` on bad input."""

    if not tag or tag != tag.strip():
        raise ValueError("tag must not be blank or padded with whitespace")
    if len(tag) > MAX_TAG_LENGTH:
        raise ValueError(f"tag must be at most {MAX_TAG_LENGTH} characters")
    if tag in {"character:", "category:"}:
        raise ValueError("tag prefix needs a name after ':'")
    return tag


def normalize_tags(tags: list[str]) -> list[str]:
    return list(dict.fromkeys(tag.strip() for tag in tags if tag.strip()))


def matches_tag(tags: list[str], keyword: str, *, exact: bool) -> bool:
    keyword = keyword.strip().removeprefix("#").casefold()
    for tag in tags:
        name = tag.split(":", 1)[1] if tag.startswith(("character:", "category:")) else tag
        if (name.casefold() == keyword if exact else keyword in name.casefold()):
            return True
    return False
