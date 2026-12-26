"""Tidy up an image prompt: framing first, in English, before generating."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field

from apps.api.dependencies import get_services
from bootstrap import ApplicationServices
from core.prompting import OrganizedPrompt, PromptOrganizeError, local_llm, organize_prompt

router = APIRouter(prefix="/prompts", tags=["prompts"])


class PromptHelperServer(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    name: str
    models: list[str]


class PromptHelpersResponse(BaseModel):
    """Language model servers running on this computer; empty when there is none."""

    model_config = ConfigDict(extra="forbid")

    servers: list[PromptHelperServer] = Field(default_factory=list)


class PromptHelperChoice(BaseModel):
    model_config = ConfigDict(extra="forbid")

    server_id: str = Field(min_length=1)
    model: str = Field(min_length=1)


class OrganizePromptRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    prompt: str = Field(min_length=1, max_length=4000)
    negative_prompt: str = Field(default="", max_length=4000)
    model_id: str | None = Field(
        default=None, description="Image model the prompt is for; decides the wording."
    )
    framing: dict[str, str] = Field(
        default_factory=dict, description="Axis to choice: people, shot, angle, placement."
    )
    helper: PromptHelperChoice | None = Field(
        default=None, description="Omit to only add the framing, without a language model."
    )


@router.get("/helpers", response_model=PromptHelpersResponse)
def list_prompt_helpers() -> PromptHelpersResponse:
    try:
        servers = local_llm.find_servers()
    except ValueError as exc:  # LOCAL_PROMPT_LLM_URL is not an allowed address
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
    return PromptHelpersResponse(
        servers=[
            PromptHelperServer(id=server.id, name=server.name, models=list(server.models))
            for server in servers
        ]
    )


def _uses_tag_style(services: ApplicationServices, model_id: str | None) -> bool:
    if not model_id:
        return False
    try:
        return "anime" in services.model_service.get_manifest(model_id, "image").tags
    except (LookupError, ValueError):
        # The wording is a preference; an unknown model is reported on generate.
        return False


@router.post("/organize", response_model=OrganizedPrompt)
def organize(
    request: OrganizePromptRequest,
    services: ApplicationServices = Depends(get_services),
) -> OrganizedPrompt:
    helper = request.helper
    try:
        return organize_prompt(
            request.prompt,
            negative_prompt=request.negative_prompt,
            framing=request.framing,
            tag_style=_uses_tag_style(services, request.model_id),
            ask=None
            if helper is None
            else lambda system, prompt: local_llm.chat(
                helper.server_id, helper.model, system, prompt
            ),
        )
    except (local_llm.LocalLlmError, PromptOrganizeError) as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc


__all__ = ["router"]
