"""Schema for declarative model definitions."""

from __future__ import annotations

from collections.abc import Mapping
import fnmatch
import re
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from core.models.image_pipelines import IMAGE_PIPELINE_FAMILIES
from core.reference_capabilities import ReferenceCapability
from core.schemas.generation import MediaType

# Field names that must never hold a literal credential value in
# `default_params` (issue #257 / #236's manifest-side counterpart). A
# manifest is committed to the repository, so a literal secret in one of
# these fields is a leaked secret the moment the commit lands. The approved
# indirection -- naming the *environment variable* that holds the value, e.g.
# `api_key_env` -- already established by
# `core.models.text_runtimes.build_openai_compatible_runtime` is exempt: any
# key ending in `_env` names a variable, not a secret.
_LITERAL_CREDENTIAL_FIELD_NAMES = frozenset(
    {
        "api_key",
        "apikey",
        "secret",
        "secret_key",
        "secretkey",
        "access_key",
        "access_token",
        "auth_token",
        "bearer_token",
        "token",
        "password",
        "credential",
        "credentials",
        "client_secret",
    }
)


def reject_literal_credential_fields(
    default_params: Mapping[str, Any], *, manifest_label: str
) -> None:
    """Raise ``ValueError`` if `default_params` holds a literal credential.

    Checked recursively because `default_params` can nest provider-specific
    config under its own keys. Reused (not re-implemented) by
    `generators/image/providers.py` so manifest-time and request-time
    checks share one field-name vocabulary.
    """

    def _walk(node: Any, path: str) -> None:
        if isinstance(node, Mapping):
            for key, value in node.items():
                key_path = f"{path}.{key}" if path else str(key)
                normalized_key = str(key).strip().lower()
                if (
                    normalized_key in _LITERAL_CREDENTIAL_FIELD_NAMES
                    and isinstance(value, str)
                    and value
                ):
                    raise ValueError(
                        f"{manifest_label}: default_params field {key_path!r} holds a "
                        "literal credential value. Manifests must never contain secrets "
                        f"-- name the environment variable instead (e.g. {key}_env) and "
                        "resolve it at runtime."
                    )
                _walk(value, key_path)
        elif isinstance(node, list):
            for index, item in enumerate(node):
                _walk(item, f"{path}[{index}]")

    _walk(default_params, "default_params")


#: Weight formats a download never fetches: they can run code when loaded.
#: ``safetensors`` and plain config/tokenizer files are the only payloads.
DOWNLOAD_BLOCKED_PATTERNS: tuple[str, ...] = (
    "*.bin",
    "*.pt",
    "*.pth",
    "*.ckpt",
    "*.pkl",
    "*.pickle",
    "*.joblib",
    "*.h5",
    "*.msgpack",
    "*.onnx",
    "*.onnx_data",
    "*.gguf",
)


#: Runtimes that open pickle weights with ``torch.load(..., weights_only=True)``,
#: which refuses to run code from the file.
WEIGHTS_ONLY_RUNTIMES: frozenset[str] = frozenset({"kokoro"})
_SHA256_RE = re.compile(r"[0-9a-f]{64}")


class ModelDownloadSpec(BaseModel):
    """Where the Setup screen may fetch a model from after the user accepts its licence.

    Only a pinned commit of a Hugging Face repository is allowed, so a manifest
    always names exactly the files the user agreed to download.
    """

    model_config = ConfigDict(extra="forbid")

    source: Literal["huggingface"] = "huggingface"
    repo_id: str = Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9_.-]*/[A-Za-z0-9_.-]+$")
    revision: str = Field(
        pattern=r"^[0-9a-f]{40}$",
        description="Full commit hash. Branch names are refused so the files cannot change.",
    )
    allow_patterns: list[str] = Field(
        min_length=1,
        description="Repository paths to fetch (fnmatch globs). Everything else is skipped.",
    )
    pickle_sha256: dict[str, str] = Field(
        default_factory=dict,
        description=(
            "SHA-256 of each file in a format that can run code when loaded, for a model "
            "published in no other format. Checked before the files are placed. Only "
            "runtimes that load them with weights_only may use it."
        ),
    )
    approx_size_bytes: int = Field(gt=0, description="Size of the selected files.")
    license_name: str = Field(min_length=1)
    license_url: str = Field(pattern=r"^https://")
    commercial_use: bool = Field(description="False when the licence forbids commercial use.")
    requires_login: bool = Field(
        default=False,
        description=(
            "True for gated repositories: the user must accept the licence on Hugging Face "
            "and sign in (`hf auth login`) before the download can start."
        ),
    )

    @field_validator("allow_patterns")
    @classmethod
    def _safe_patterns(cls, patterns: list[str]) -> list[str]:
        for pattern in patterns:
            if not pattern or pattern.startswith("/") or ".." in pattern.split("/"):
                raise ValueError(f"download pattern must be a relative path: {pattern!r}")
        return patterns

    @model_validator(mode="after")
    def _pickle_files_are_pinned(self) -> "ModelDownloadSpec":
        for pattern in self.allow_patterns:
            if pattern not in self.pickle_sha256 and any(
                fnmatch.fnmatch(pattern, blocked) for blocked in DOWNLOAD_BLOCKED_PATTERNS
            ):
                raise ValueError(
                    f"download pattern {pattern!r} selects a format that can run code when "
                    "loaded; only safetensors and config files may be downloaded."
                )
        if self.pickle_sha256:
            # The blocked formats are no longer skipped for this repository, so a
            # glob could pull in a file nobody pinned.
            if any(char in pattern for pattern in self.allow_patterns for char in "*?["):
                raise ValueError("a download with pickle_sha256 must name every file exactly.")
            unknown = sorted(set(self.pickle_sha256) - set(self.allow_patterns))
            if unknown:
                raise ValueError(f"pickle_sha256 names files that are not downloaded: {unknown}")
            if not all(_SHA256_RE.fullmatch(value) for value in self.pickle_sha256.values()):
                raise ValueError("pickle_sha256 values must be 64 lowercase hex characters.")
        return self

    @property
    def ignore_patterns(self) -> list[str]:
        return [] if self.pickle_sha256 else list(DOWNLOAD_BLOCKED_PATTERNS)

    @property
    def page_url(self) -> str:
        return f"https://huggingface.co/{self.repo_id}"


class ModelManifest(BaseModel):
    """Declarative metadata for a loadable model."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, description="Internal manifest identifier.")
    public_id: str | None = Field(
        default=None,
        min_length=1,
        description="Public model identifier returned by GET /models.",
    )
    display_name: str = Field(min_length=1)
    media_type: MediaType
    task_type: str = Field(min_length=1)
    provider: str = Field(min_length=1)
    runtime: str = Field(min_length=1)
    local_path: str | None = None
    remote_ref: str | None = None
    loader: str = Field(min_length=1)
    dtype: str | None = None
    revision: str | None = None
    default_params: dict[str, Any] = Field(default_factory=dict)
    aliases: list[str] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)
    is_default: bool = False
    enabled: bool = True
    pipeline_class: str | None = Field(
        default=None,
        description=(
            "Diffusers pipeline class for an image manifest (e.g. FluxPipeline). "
            "Absent means StableDiffusionXLPipeline -- never inferred from the id."
        ),
    )
    download: ModelDownloadSpec | None = Field(
        default=None,
        description=(
            "Pinned source the Setup screen can download from after the user accepts "
            "the licence. Absent means the files must be placed by hand."
        ),
    )
    reference_capability: ReferenceCapability | None = Field(
        default=None,
        description=(
            "Reference-image conditioning (character/location) this model supports, "
            "if any. Absent means unsupported — never inferred from id/provider/tags."
        ),
    )

    @model_validator(mode="after")
    def validate_manifest(self) -> "ModelManifest":
        if not self.local_path and not self.remote_ref:
            raise ValueError("Model manifest requires local_path or remote_ref.")
        seen_aliases: set[str] = set()
        for alias in self.aliases:
            if alias in seen_aliases:
                raise ValueError(f"Duplicate model alias in manifest {self.id!r}: {alias}")
            seen_aliases.add(alias)
        if self.public_model_id in seen_aliases:
            raise ValueError(
                f"Public model id must not be duplicated in aliases: {self.public_model_id}"
            )
        if self.pipeline_class is not None:
            if self.media_type != "image":
                raise ValueError(
                    f"Manifest {self.id!r}: pipeline_class is only valid for image manifests."
                )
            if self.pipeline_class not in IMAGE_PIPELINE_FAMILIES:
                supported = ", ".join(sorted(IMAGE_PIPELINE_FAMILIES))
                raise ValueError(
                    f"Manifest {self.id!r}: unsupported pipeline_class "
                    f"{self.pipeline_class!r}. Use one of: {supported}."
                )
        if (
            self.download is not None
            and self.download.pickle_sha256
            and self.runtime not in WEIGHTS_ONLY_RUNTIMES
        ):
            raise ValueError(
                f"Manifest {self.id!r}: runtime {self.runtime!r} may not download files "
                "that can run code when loaded."
            )
        reject_literal_credential_fields(self.default_params, manifest_label=self.id)
        return self

    @property
    def public_model_id(self) -> str:
        return self.public_id or self.id


__all__ = ["ModelManifest", "reject_literal_credential_fields"]
