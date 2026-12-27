"""Prompt composition: turn declarative intent into a reproducible prompt."""

from . import local_llm
from .composer import (
    TEMPLATE_NEGATIVE_TAILS,
    TEMPLATE_TAILS,
    ComposedPrompt,
    PromptComposer,
    PromptSpec,
)
from .organizer import OrganizedPrompt, PromptOrganizeError, organize_prompt
from .patterns import get_axis_catalog, list_axis_catalogs
from .variation import VariationPlan, plan_variation

__all__ = [
    "ComposedPrompt",
    "OrganizedPrompt",
    "PromptComposer",
    "PromptOrganizeError",
    "PromptSpec",
    "TEMPLATE_NEGATIVE_TAILS",
    "TEMPLATE_TAILS",
    "VariationPlan",
    "get_axis_catalog",
    "list_axis_catalogs",
    "local_llm",
    "organize_prompt",
    "plan_variation",
]
