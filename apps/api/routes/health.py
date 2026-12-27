from fastapi import APIRouter
from pydantic import BaseModel

from core.version import get_release_tag, get_version

router = APIRouter(tags=["health"])


class HealthResponse(BaseModel):
    status: str


@router.get("/health", response_model=HealthResponse)
def health_check() -> HealthResponse:
    return HealthResponse(status="ok")


@router.get("/version")
def version_info() -> dict[str, str]:
    """Report the running release version.

    Gate 5 of the release checklist requires tag/artifact/version consistency
    to be verifiable. This endpoint exposes the repository-root ``VERSION``
    file, which is also what the artifact builder names the tarball after, so a
    running instance can be checked against the tag it was cut from.
    """

    return {"version": get_version(), "release_tag": get_release_tag()}
