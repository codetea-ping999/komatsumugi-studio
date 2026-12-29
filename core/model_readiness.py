"""Shared readiness rules for locally installed model weights and processor assets.

`GET /models`, `scripts/check_local_setup.py`, `scripts/smoke_cogvideox.py`,
the CogVideoX adapter, and the runtime loaders all answer the same question:
are the files a loader will actually open present on disk? Keeping the rules
in one module stops `/models` from advertising a model as available when only
its `model_index.json` or `config.json` is checked into the repository.

Requirements are derived from the pipeline's own `model_index.json` rather
than hard-coded per model, so a new Diffusers pipeline is validated without
touching this module.

This module depends on the standard library only, so scripts can import it
without pulling in the FastAPI/pydantic stack.
"""

from __future__ import annotations

import importlib.util
import json
import os
import re
import sys
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path, PurePath
from typing import Any, Protocol

_REPO_ROOT = Path(__file__).resolve().parents[1]

STATUS_READY = "ready"
STATUS_CONFIGURED = "configured"
STATUS_NOT_RUNNING = "not_running"
STATUS_MISSING_FILES = "missing_files"
STATUS_INVALID_CONFIGURATION = "invalid_configuration"
STATUS_SCAFFOLD = "scaffold"

#: File patterns accepted as "real weights" for a component directory.
WEIGHT_PATTERNS: tuple[str, ...] = ("*.safetensors", "*.bin")
_WEIGHT_INDEX_PATTERNS: tuple[str, ...] = (
    "*.safetensors.index.json",
    "*.bin.index.json",
)
_SHARD_NAME_RE = re.compile(
    r"^(?P<prefix>.+)-(?P<part>\d{5})-of-(?P<total>\d{5})"
    r"(?P<suffix>\.(?:safetensors|bin))$"
)

#: Components that ship configuration only and never carry weight files.
_CONFIG_ONLY_COMPONENTS: frozenset[str] = frozenset({"scheduler"})
_CONFIG_ONLY_PREFIXES: tuple[str, ...] = ("tokenizer", "feature_extractor", "image_processor")
_TRANSFORMERS_PROCESSOR_CONFIGS: tuple[str, ...] = (
    "preprocessor_config.json",
    "tokenizer_config.json",
)
_AUDIOCRAFT_MODEL_FILES: tuple[str, ...] = (
    "state_dict.bin",
    "compression_state_dict.bin",
)
#: Everything ACE-Step looks for before it falls back to downloading.
_ACESTEP_COMPONENTS: tuple[str, ...] = (
    "acestep-v15-turbo",
    "vae",
    "Qwen3-Embedding-0.6B",
    "acestep-5Hz-lm-1.7B",
)
#: What ``acemusic.generate`` loads on the plain Transformers backend.
_ACE_MUSIC_FLASH_FILES: tuple[str, ...] = (
    "lm/model.safetensors",
    "lm/loop/weights.safetensors",
    "lm/tokenizer.json",
    "dit/weights.safetensors",
    "dit/tokenizer/tokenizer.json",
    "decoder/weights.safetensors",
)
#: One Stable Audio 3 Medium download, including its text encoder.
_STABLE_AUDIO_3_FILES: tuple[str, ...] = (
    "model_config.json",
    "model.safetensors",
    "t5gemma-b-b-ul2/config.json",
    "t5gemma-b-b-ul2/model.safetensors",
    "t5gemma-b-b-ul2/tokenizer.json",
)
_AUDIOCRAFT_T5_FILES: tuple[str, ...] = (
    "config.json",
    "model.safetensors",
    "spiece.model",
)

#: ``GET /models`` waits at most this long for a local engine to answer.
_ENGINE_PROBE_TIMEOUT_SECONDS = 0.5

#: Runtimes whose local files this module can actually validate. Only these may
#: receive files through ``POST /models/{model_id}/install``: for any other runtime
#: an existing directory is all readiness can check, so an arbitrary folder would
#: pass and be copied wholesale.
LOCAL_INSTALL_RUNTIMES: frozenset[str] = frozenset(
    {"diffusers", "transformers", "audiocraft", "learned", "llama_cpp", "kokoro"}
)


class ManifestLike(Protocol):
    """Structural view of the manifest fields readiness rules depend on."""

    id: str
    runtime: str
    local_path: str | None
    remote_ref: str | None
    default_params: Mapping[str, Any]


@dataclass(frozen=True)
class ModelReadiness:
    """Whether a manifest's local files satisfy its runtime requirements."""

    status: str
    message: str
    missing: tuple[str, ...] = ()

    @property
    def is_ready(self) -> bool:
        return self.status in {STATUS_READY, STATUS_CONFIGURED}


def resolve_repo_path(path_value: str, *, repo_root: Path | None = None) -> Path:
    """Resolve a manifest path relative to the repository root."""

    candidate = Path(path_value).expanduser()
    if candidate.is_absolute():
        return candidate.resolve()
    return ((repo_root or _REPO_ROOT) / candidate).resolve()


def evaluate_manifest_readiness(
    manifest: ManifestLike,
    *,
    repo_root: Path | None = None,
) -> ModelReadiness:
    """Evaluate readiness for a parsed :class:`ModelManifest`."""

    return evaluate_readiness(
        runtime=manifest.runtime,
        local_path=manifest.local_path,
        remote_ref=getattr(manifest, "remote_ref", None),
        default_params=manifest.default_params,
        manifest_id=getattr(manifest, "id", None),
        repo_root=repo_root,
    )


def evaluate_manifest_availability(
    manifest: ManifestLike,
    *,
    repo_root: Path | None = None,
) -> ModelReadiness:
    """Readiness as the Studio shows it: a local engine must also be answering.

    ``evaluate_manifest_readiness`` only checks files and configuration, so
    VOICEVOX counted as usable on every machine, installed or not. Asking the
    engine takes one short request to the configured address. A text endpoint
    such as Ollama is asked the same way.
    """

    readiness = evaluate_manifest_readiness(manifest, repo_root=repo_root)
    if readiness.status != STATUS_CONFIGURED:
        return readiness
    if manifest.runtime == "voicevox_http":
        return _probe_voicevox(getattr(manifest, "remote_ref", None))
    if manifest.runtime == "openai_compatible":
        return _probe_text_endpoint(
            getattr(manifest, "remote_ref", None) or "", manifest.default_params
        )
    return readiness


def _probe_text_endpoint(remote_ref: str, params: Mapping[str, Any]) -> ModelReadiness:
    """Ask the endpoint which models it serves, without loading one."""

    import httpx

    from core.models.text_runtimes import resolve_text_endpoint, text_endpoint_origin

    base_url = resolve_text_endpoint(remote_ref)
    origin = text_endpoint_origin(base_url)
    api_key_env = params.get("api_key_env")
    api_key = os.getenv(str(api_key_env), "") if api_key_env else ""
    try:
        response = httpx.get(
            f"{base_url}/models",
            headers={"Authorization": f"Bearer {api_key}"} if api_key else {},
            timeout=_ENGINE_PROBE_TIMEOUT_SECONDS,
        )
    except (httpx.HTTPError, httpx.InvalidURL):
        return ModelReadiness(
            STATUS_NOT_RUNNING,
            f"The text endpoint is not running at {origin}. Start it, then check again.",
        )

    if response.status_code in {401, 403}:
        hint = f" Check {api_key_env} in .env, then restart the Studio." if api_key_env else ""
        return ModelReadiness(
            STATUS_INVALID_CONFIGURATION,
            f"The text endpoint at {origin} refused access "
            f"(HTTP {response.status_code}).{hint}",
        )
    ready = ModelReadiness(STATUS_READY, f"The text endpoint is running at {origin}.")
    # Listing models is optional for a compatible server, so a missing route
    # only proves that the server is up.
    if response.status_code in {404, 405, 501}:
        return ready
    if not response.is_success:
        return ModelReadiness(
            STATUS_NOT_RUNNING,
            f"The text endpoint at {origin} is not available "
            f"(HTTP {response.status_code}). Check the server, then check again.",
        )

    model_name = str(params.get("model_name") or "")
    try:
        served = {str(item["id"]) for item in response.json()["data"]}
    except (ValueError, KeyError, TypeError):
        return ready
    if not model_name:
        return ready
    # Ollama lists an untagged name as "<name>:latest".
    if served.isdisjoint({model_name, f"{model_name}:latest"}):
        return ModelReadiness(
            STATUS_MISSING_FILES,
            f"The text endpoint at {origin} does not have the model {model_name!r}. "
            "Add it there (for Ollama: ollama pull), then check again.",
            (model_name,),
        )
    return ready


def _probe_voicevox(remote_ref: str | None) -> ModelReadiness:
    import os

    import httpx

    from core.models.audio_runtimes import audio_endpoint_origin, resolve_audio_endpoint

    base_url = resolve_audio_endpoint(
        os.getenv("VOICEVOX_BASE_URL", "").strip() or remote_ref or ""
    )
    origin = audio_endpoint_origin(base_url)
    try:
        response = httpx.get(
            f"{base_url}/version", timeout=_ENGINE_PROBE_TIMEOUT_SECONDS, trust_env=False
        )
        response.raise_for_status()
    except (httpx.HTTPError, httpx.InvalidURL):
        return ModelReadiness(
            STATUS_NOT_RUNNING,
            f"VOICEVOX is not running at {origin}. Install and start VOICEVOX, then check again.",
        )
    return ModelReadiness(STATUS_READY, f"VOICEVOX is running at {origin}.")


def evaluate_manifest_payload(
    payload: Mapping[str, Any],
    *,
    repo_root: Path | None = None,
) -> ModelReadiness:
    """Evaluate readiness for a raw manifest JSON payload."""

    local_path = payload.get("local_path")
    remote_ref = payload.get("remote_ref")
    default_params = payload.get("default_params")
    manifest_id = payload.get("id")
    return evaluate_readiness(
        runtime=str(payload.get("runtime") or ""),
        local_path=local_path if isinstance(local_path, str) else None,
        remote_ref=remote_ref if isinstance(remote_ref, str) else None,
        default_params=default_params if isinstance(default_params, Mapping) else None,
        manifest_id=manifest_id if isinstance(manifest_id, str) else None,
        repo_root=repo_root,
    )


def evaluate_readiness(
    *,
    runtime: str,
    local_path: str | None,
    remote_ref: str | None = None,
    default_params: Mapping[str, Any] | None = None,
    manifest_id: str | None = None,
    repo_root: Path | None = None,
) -> ModelReadiness:
    """Evaluate readiness from the manifest fields that describe local files."""

    params = dict(default_params or {})
    if runtime == "voicevox_http":
        return _voicevox_readiness(remote_ref)
    if runtime == "cloud_http_tts":
        return _cloud_http_tts_readiness(remote_ref, params, manifest_id)
    if runtime == "openai_compatible":
        return _text_endpoint_readiness(remote_ref)
    if not local_path:
        return ModelReadiness(
            STATUS_MISSING_FILES,
            "Manifest does not define a local model path.",
        )

    model_root = resolve_repo_path(local_path, repo_root=repo_root)
    if not model_root.exists():
        return ModelReadiness(
            STATUS_MISSING_FILES,
            f"Local model path is missing: {local_path}",
            (local_path,),
        )

    if runtime == "diffusers":
        return diffusers_pipeline_readiness(model_root)
    if runtime == "transformers":
        return transformers_model_readiness(model_root)
    if runtime == "audiocraft":
        return audiocraft_model_readiness(model_root)
    if runtime == "acestep-external":
        return acestep_readiness(model_root)
    if runtime == "ace-music-flash":
        return ace_music_flash_readiness(model_root)
    if runtime == "stable-audio-3":
        return stable_audio_3_readiness(model_root)
    if runtime == "learned":
        return _learned_runtime_readiness(model_root, params, repo_root=repo_root)
    if runtime == "llama_cpp":
        return llama_cpp_model_readiness(model_root, params)
    if runtime == "kokoro":
        return kokoro_model_readiness(model_root)
    return ModelReadiness(STATUS_READY, "Local runtime files are ready.")


def supports_local_install(runtime: str) -> bool:
    """Whether files for ``runtime`` can be validated before they are placed."""

    return runtime in LOCAL_INSTALL_RUNTIMES


def llama_cpp_model_file(model_root: Path, params: Mapping[str, Any]) -> Path | None:
    """The GGUF file the llama.cpp loader would open, or ``None`` if it is ambiguous.

    Mirrors ``LlamaCppTextLoader._resolve_model_file``: a ``.gguf`` path is used as
    is, ``default_params.model_file`` names a file inside the directory, otherwise
    exactly one ``*.gguf`` must sit directly in the directory.
    """

    if model_root.is_file():
        return model_root if model_root.suffix == ".gguf" else None
    configured = _configured_model_file(params)
    if configured is not None:
        if not _is_relative_inside(configured):
            return None
        candidate = model_root / configured
        return candidate if candidate.is_file() else None
    # The loader globs ``*.gguf`` without filtering, so a folder named ``x.gguf``
    # next to the weight also makes it ambiguous.
    matches = sorted(model_root.glob("*.gguf"))
    if len(matches) == 1 and matches[0].is_file():
        return matches[0]
    return None


def _configured_model_file(params: Mapping[str, Any]) -> str | None:
    configured = params.get("model_file")
    if isinstance(configured, str) and configured.strip():
        return configured.strip()
    return None


def _is_relative_inside(value: str) -> bool:
    """A relative path that stays inside its folder (no absolute path, no ``..``)."""

    candidate = PurePath(value)
    return not candidate.is_absolute() and ".." not in candidate.parts and bool(candidate.parts)


def llama_cpp_model_readiness(model_root: Path, params: Mapping[str, Any]) -> ModelReadiness:
    """Check that the llama.cpp loader will find exactly one GGUF weight file."""

    if llama_cpp_model_file(model_root, params) is not None:
        return ModelReadiness(STATUS_READY, "GGUF model file is ready.")
    configured = _configured_model_file(params)
    if configured is not None:
        if not _is_relative_inside(configured):
            return ModelReadiness(
                STATUS_INVALID_CONFIGURATION,
                "default_params.model_file must be a file name inside the model folder: "
                f"{configured}",
            )
        return ModelReadiness(
            STATUS_MISSING_FILES,
            f"Configured GGUF model_file is missing: {configured}",
            (configured,),
        )
    count = len(list(model_root.glob("*.gguf"))) if model_root.is_dir() else 0
    if count > 1:
        return ModelReadiness(
            STATUS_INVALID_CONFIGURATION,
            "More than one .gguf file is in the model folder; keep one or set "
            "default_params.model_file.",
        )
    return ModelReadiness(
        STATUS_MISSING_FILES,
        "No .gguf weight file is directly in the model folder.",
        ("*.gguf",),
    )


def kokoro_model_readiness(model_root: Path) -> ModelReadiness:
    """Check for the Kokoro ``config.json`` and its single ``.pth`` weight file."""

    missing: list[str] = []
    if not (model_root / "config.json").is_file():
        missing.append("config.json")
    weights = [path for path in model_root.glob("*.pth") if path.is_file()]
    if not weights:
        missing.append("*.pth")
    if missing:
        return ModelReadiness(
            STATUS_MISSING_FILES,
            "Kokoro model files are missing: " + ", ".join(missing),
            tuple(missing),
        )
    if len(weights) > 1:
        return ModelReadiness(
            STATUS_INVALID_CONFIGURATION,
            "More than one .pth weight file is in the Kokoro model folder; keep one.",
        )
    return ModelReadiness(STATUS_READY, "Kokoro model files are ready.")


def _text_endpoint_readiness(remote_ref: str | None) -> ModelReadiness:
    """Report endpoint configuration without contacting the server."""

    from core.models.text_runtimes import resolve_text_endpoint, text_endpoint_origin

    try:
        origin = text_endpoint_origin(resolve_text_endpoint(remote_ref or ""))
    except ValueError:
        return ModelReadiness(
            STATUS_INVALID_CONFIGURATION,
            "Text endpoint configuration is missing, invalid, or disallowed.",
        )
    return ModelReadiness(
        STATUS_CONFIGURED,
        f"Text endpoint is configured at {origin}. A server that is not running "
        "will fail the job.",
    )


def _voicevox_readiness(remote_ref: str | None) -> ModelReadiness:
    """Report endpoint configuration without probing the service or leaking its path."""

    import os

    from core.models.audio_runtimes import audio_endpoint_origin

    configured_base_url = os.getenv("VOICEVOX_BASE_URL", "").strip()
    base_url = configured_base_url or remote_ref
    if not base_url:
        return ModelReadiness(
            STATUS_INVALID_CONFIGURATION,
            "VOICEVOX endpoint URL is not configured.",
        )
    try:
        origin = audio_endpoint_origin(base_url)
    except ValueError:
        return ModelReadiness(
            STATUS_INVALID_CONFIGURATION,
            "VOICEVOX endpoint configuration is invalid or disallowed.",
        )
    return ModelReadiness(
        STATUS_CONFIGURED,
        f"VOICEVOX endpoint is configured at {origin}. Availability is checked "
        "when generation starts; an engine that is not running will fail that job.",
    )


def _cloud_http_tts_readiness(
    remote_ref: str | None,
    default_params: Mapping[str, Any],
    manifest_id: str | None,
) -> ModelReadiness:
    """Report cloud TTS configuration status without probing the network or leaking its path.

    ``ModelService.resolve_runtime()`` can only load this runtime once both
    the global and manifest-specific cloud opt-in switches are set and its
    API key is present (see ``core/models/cloud_guard.py``), so readiness
    checks the same conditions -- otherwise `/models` could advertise a
    manifest as available that ``resolve_runtime()`` immediately rejects.
    """

    import os

    from core.models.audio_runtimes import cloud_endpoint_origin
    from core.models.cloud_guard import cloud_provider_env_flag

    if not remote_ref:
        return ModelReadiness(
            STATUS_INVALID_CONFIGURATION,
            "Cloud TTS endpoint URL is not configured.",
        )
    try:
        origin = cloud_endpoint_origin(remote_ref)
    except ValueError:
        return ModelReadiness(
            STATUS_INVALID_CONFIGURATION,
            "Cloud TTS endpoint configuration is invalid or disallowed.",
        )

    api_key_env = str(default_params.get("api_key_env") or "").strip()
    if not api_key_env:
        return ModelReadiness(
            STATUS_INVALID_CONFIGURATION,
            "Cloud TTS manifest is missing default_params.api_key_env.",
        )

    missing: list[str] = []
    if os.getenv("ALLOW_CLOUD_PROVIDERS", "").strip().lower() != "true":
        missing.append("ALLOW_CLOUD_PROVIDERS=true")
    if manifest_id is not None:
        provider_flag = cloud_provider_env_flag(manifest_id)
        if os.getenv(provider_flag, "").strip().lower() != "true":
            missing.append(f"{provider_flag}=true")
    if not os.getenv(api_key_env, "").strip():
        missing.append(f"the {api_key_env} API key")

    if missing:
        return ModelReadiness(
            STATUS_MISSING_FILES,
            f"Cloud TTS endpoint is configured at {origin}, but still needs: "
            + ", ".join(missing) + ".",
        )
    return ModelReadiness(
        STATUS_CONFIGURED,
        f"Cloud TTS endpoint is configured at {origin}. Availability is checked "
        "when generation starts; a provider outage will fail that job.",
    )


def diffusers_pipeline_readiness(
    pipeline_path: Path,
    *,
    label: str = "Diffusers",
) -> ModelReadiness:
    """Check a Diffusers pipeline directory against its own `model_index.json`."""

    missing = missing_diffusers_files(pipeline_path)
    if missing:
        return ModelReadiness(
            STATUS_MISSING_FILES,
            f"{label} model files are missing: " + ", ".join(missing),
            tuple(missing),
        )
    return ModelReadiness(STATUS_READY, f"{label} model files are ready.")


def transformers_model_readiness(
    model_path: Path,
    *,
    label: str = "Transformers",
) -> ModelReadiness:
    """Check a Transformers checkpoint directory for its config and weights."""

    missing = missing_transformers_files(model_path)
    if missing:
        return ModelReadiness(
            STATUS_MISSING_FILES,
            f"{label} model files are missing: " + ", ".join(missing),
            tuple(missing),
        )
    return ModelReadiness(STATUS_READY, f"{label} model files are ready.")


def audiocraft_model_readiness(
    model_path: Path,
    *,
    label: str = "AudioCraft",
) -> ModelReadiness:
    """Check the optional AudioCraft dependency and local exported checkpoint."""

    if importlib.util.find_spec("audiocraft") is None:
        return ModelReadiness(
            STATUS_MISSING_FILES,
            "AudioCraft dependency is not installed. "
            "Install the optional AudioCraft 1.3 runtime described in "
            "docs/model-download-guide.md.",
            ("python:audiocraft",),
        )

    missing = [
        name for name in _AUDIOCRAFT_MODEL_FILES if not (model_path / name).is_file()
    ]
    t5_root = model_path / "t5-base"
    missing.extend(
        f"t5-base/{name}"
        for name in _AUDIOCRAFT_T5_FILES
        if not (t5_root / name).is_file()
    )
    if missing:
        return ModelReadiness(
            STATUS_MISSING_FILES,
            f"{label} model files are missing: " + ", ".join(missing),
            tuple(missing),
        )
    return ModelReadiness(
        STATUS_READY,
        f"{label} dependency, checkpoint, and local T5 files are ready.",
    )


def missing_diffusers_files(pipeline_path: Path) -> list[str]:
    """Return pipeline-relative paths that a Diffusers load would need."""

    index_payload = _read_model_index(pipeline_path)
    if index_payload is None:
        return ["model_index.json"]

    missing: list[str] = []
    for component, spec in sorted(index_payload.items()):
        if component.startswith("_") or not _is_component_spec(spec):
            continue
        component_root = pipeline_path / component
        config_name = _component_config_name(component)
        if not (component_root / config_name).exists():
            missing.append(f"{component}/{config_name}")
        if component.startswith("tokenizer"):
            missing.extend(
                f"{component}/{name}"
                for name in _missing_tokenizer_assets(component_root, class_name=spec[1])
            )
        if _component_needs_weights(component):
            missing.extend(
                f"{component}/{name}" for name in _missing_weight_files(component_root)
            )
    return missing


def missing_transformers_files(model_path: Path) -> list[str]:
    """Return model-relative paths that a Transformers load would need."""

    missing: list[str] = []
    if not (model_path / "config.json").exists():
        missing.append("config.json")
    missing.extend(_missing_weight_files(model_path))
    missing.extend(
        name
        for name in _TRANSFORMERS_PROCESSOR_CONFIGS
        if not (model_path / name).exists()
    )
    missing.extend(_missing_tokenizer_assets(model_path))
    return missing


def acestep_interpreter(project_root: Path) -> tuple[str, list[str]]:
    """Return the interpreter and extra import paths ACE-Step runs with.

    ``ACESTEP_PYTHON`` / ``ACESTEP_PYTHONPATH`` win over ``local-runtime.json``,
    which wins over a ``.venv`` inside the project. Relative paths are read from
    the API's working directory and returned absolute, because the bridge starts
    somewhere else.
    """

    config: dict[str, Any] = {}
    config_path = project_root / "local-runtime.json"
    if config_path.is_file():
        loaded = json.loads(config_path.read_text(encoding="utf-8"))
        if not isinstance(loaded, dict):
            raise ValueError("local-runtime.json must contain a JSON object.")
        config = loaded

    env_path = os.getenv("ACESTEP_PYTHONPATH", "").strip()
    entries = env_path.split(os.pathsep) if env_path else config.get("pythonpath_entries")
    if entries is not None and not isinstance(entries, list):
        raise ValueError("local-runtime.json pythonpath_entries must be a list.")
    # absolute(), not resolve(): following a venv's python symlink would leave the venv.
    import_paths = [
        str(Path(str(entry).strip()).absolute()) for entry in entries or [] if str(entry).strip()
    ]

    configured = os.getenv("ACESTEP_PYTHON", "").strip() or str(
        config.get("python_executable") or ""
    ).strip()
    if configured:
        return str(Path(configured).absolute()), import_paths
    relative = "Scripts/python.exe" if sys.platform == "win32" else "bin/python"
    return str((project_root / ".venv" / relative).absolute()), import_paths


def acestep_readiness(project_root: Path) -> ModelReadiness:
    """Check ACE-Step's code, checkpoints and separate interpreter."""

    missing = [] if (project_root / "acestep").is_dir() else ["acestep"]
    for component in _ACESTEP_COMPONENTS:
        directory = project_root / "checkpoints" / component
        if not any(any(directory.glob(pattern)) for pattern in WEIGHT_PATTERNS):
            missing.append(f"checkpoints/{component}")
    try:
        python_executable, import_paths = acestep_interpreter(project_root)
    except (OSError, ValueError) as exc:
        return ModelReadiness(
            STATUS_INVALID_CONFIGURATION, f"ACE-Step local-runtime.json is invalid: {exc}"
        )
    if missing:
        return ModelReadiness(
            STATUS_MISSING_FILES,
            "ACE-Step files are missing: " + ", ".join(missing),
            tuple(missing),
        )
    if not Path(python_executable).is_file() or not all(
        Path(entry).exists() for entry in import_paths
    ):
        return ModelReadiness(
            STATUS_INVALID_CONFIGURATION,
            "ACE-Step's Python environment was not found. Update python_executable and "
            "pythonpath_entries in local-runtime.json.",
        )
    return ModelReadiness(STATUS_READY, "ACE-Step runtime files are ready.")


@dataclass(frozen=True)
class SideRuntimePaths:
    """Where a model that runs in its own interpreter keeps its three parts."""

    python_executable: Path
    source_root: Path
    models_root: Path


def side_runtime_paths(root: Path) -> SideRuntimePaths:
    """Read ``local-runtime.json``; anything it leaves out is looked for in ``root``."""

    config: dict[str, Any] = {}
    config_path = root / "local-runtime.json"
    if config_path.is_file():
        loaded = json.loads(config_path.read_text(encoding="utf-8"))
        if not isinstance(loaded, dict):
            raise ValueError("local-runtime.json must contain a JSON object.")
        config = loaded

    def configured(key: str, default: Path) -> Path:
        value = str(config.get(key) or "").strip()
        return root / value if value else default

    relative = "Scripts/python.exe" if sys.platform == "win32" else "bin/python"
    return SideRuntimePaths(
        python_executable=configured("python_executable", root / ".venv" / relative),
        source_root=configured("source_root", root),
        models_root=configured("models_root", root / "models"),
    )


def ace_music_flash_readiness(root: Path) -> ModelReadiness:
    """Check ACE Music V1 Flash's code, weights and separate interpreter."""

    try:
        paths = side_runtime_paths(root)
    except (OSError, ValueError) as exc:
        return ModelReadiness(
            STATUS_INVALID_CONFIGURATION,
            f"ACE Music V1 Flash local-runtime.json is invalid: {exc}",
        )
    if (
        not paths.python_executable.is_file()
        or not (paths.source_root / "acemusic" / "generate.py").is_file()
    ):
        return ModelReadiness(
            STATUS_INVALID_CONFIGURATION,
            "ACE Music V1 Flash's program was not found. Update python_executable and "
            "source_root in local-runtime.json.",
        )
    missing = tuple(
        name for name in _ACE_MUSIC_FLASH_FILES if not (paths.models_root / name).is_file()
    )
    if missing:
        return ModelReadiness(
            STATUS_MISSING_FILES,
            "ACE Music V1 Flash model files are missing: " + ", ".join(missing),
            missing,
        )
    return ModelReadiness(STATUS_READY, "ACE Music V1 Flash runtime files are ready.")


def stable_audio_3_readiness(root: Path) -> ModelReadiness:
    """Check Stable Audio 3's weights and separate interpreter."""

    try:
        paths = side_runtime_paths(root)
    except (OSError, ValueError) as exc:
        return ModelReadiness(
            STATUS_INVALID_CONFIGURATION,
            f"Stable Audio 3 local-runtime.json is invalid: {exc}",
        )
    if not paths.python_executable.is_file():
        return ModelReadiness(
            STATUS_INVALID_CONFIGURATION,
            "Stable Audio 3's Python environment was not found. Update python_executable "
            "in local-runtime.json.",
        )
    missing = tuple(
        name for name in _STABLE_AUDIO_3_FILES if not (paths.models_root / name).is_file()
    )
    if missing:
        return ModelReadiness(
            STATUS_MISSING_FILES,
            "Stable Audio 3 model files are missing: " + ", ".join(missing),
            missing,
        )
    return ModelReadiness(STATUS_READY, "Stable Audio 3 runtime files are ready.")


def runs_on_this_machine(params: Mapping[str, Any]) -> bool:
    """False when the manifest needs an NVIDIA GPU and this machine cannot use one."""

    return params.get("requires_cuda") is not True or _cuda_available()


def _cuda_available() -> bool:
    if sys.platform == "darwin":
        return False
    try:
        import torch
    except (ImportError, OSError):
        return False
    return bool(torch.cuda.is_available())


def _learned_runtime_readiness(
    adapter_root: Path,
    params: Mapping[str, Any],
    *,
    repo_root: Path | None,
) -> ModelReadiness:
    if params.get("runtime_status") == "scaffold":
        return ModelReadiness(STATUS_SCAFFOLD, "Learned runtime adapter is still a scaffold.")

    entrypoint_name = str(params.get("entrypoint") or "runtime.py")
    if not (adapter_root / entrypoint_name).exists():
        return ModelReadiness(
            STATUS_MISSING_FILES,
            f"Learned runtime entrypoint is missing: {entrypoint_name}",
            (entrypoint_name,),
        )

    # Checked before the files: a machine that can never run the model should
    # say so before it asks for a large download.
    if not runs_on_this_machine(params):
        return ModelReadiness(
            STATUS_INVALID_CONFIGURATION,
            "This model needs an NVIDIA GPU and a CUDA build of PyTorch.",
        )

    pipeline_value = params.get("pipeline_path")
    if not isinstance(pipeline_value, str) or not pipeline_value.strip():
        return ModelReadiness(
            STATUS_MISSING_FILES,
            "Learned runtime pipeline_path is not configured.",
        )

    pipeline_path = resolve_repo_path(pipeline_value, repo_root=repo_root)
    missing = missing_diffusers_files(pipeline_path)
    if missing:
        return ModelReadiness(
            STATUS_MISSING_FILES,
            f"Learned runtime weights are incomplete under {pipeline_value}: "
            + ", ".join(missing),
            tuple(missing),
        )
    return ModelReadiness(
        STATUS_READY,
        "Learned runtime adapter and local model files are ready.",
    )


def _read_model_index(pipeline_path: Path) -> dict[str, Any] | None:
    index_path = pipeline_path / "model_index.json"
    try:
        payload = json.loads(index_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return payload if isinstance(payload, dict) else None


def _is_component_spec(spec: Any) -> bool:
    # Diffusers records each component as [library, class]; optional slots that
    # were saved as [null, null] carry no files.
    return (
        isinstance(spec, (list, tuple))
        and len(spec) == 2
        and all(isinstance(entry, str) and entry for entry in spec)
    )


def _component_config_name(component: str) -> str:
    if component in _CONFIG_ONLY_COMPONENTS:
        return "scheduler_config.json"
    if component.startswith("tokenizer"):
        return "tokenizer_config.json"
    if component.startswith(("feature_extractor", "image_processor")) or component.endswith(
        "processor"
    ):
        return "preprocessor_config.json"
    return "config.json"


def _component_needs_weights(component: str) -> bool:
    if component in _CONFIG_ONLY_COMPONENTS:
        return False
    if component.startswith(_CONFIG_ONLY_PREFIXES) or component.endswith("processor"):
        return False
    return True


def _missing_weight_files(component_root: Path) -> list[str]:
    """Return missing files unless one complete local weight set is present."""

    index_missing: list[str] = []
    for index_path in sorted(
        path
        for pattern in _WEIGHT_INDEX_PATTERNS
        for path in component_root.glob(pattern)
    ):
        try:
            payload = json.loads(index_path.read_text(encoding="utf-8"))
            weight_map = payload.get("weight_map") if isinstance(payload, dict) else None
        except (OSError, ValueError):
            weight_map = None
        if not isinstance(weight_map, Mapping) or not weight_map:
            index_missing.append(index_path.name)
            continue
        referenced_files = sorted(
            {
                filename
                for filename in weight_map.values()
                if isinstance(filename, str) and filename
            }
        )
        if not referenced_files:
            index_missing.append(index_path.name)
            continue
        missing = [
            filename for filename in referenced_files if not (component_root / filename).is_file()
        ]
        if not missing:
            return []
        index_missing.extend(missing)

    weight_files = sorted(
        path
        for pattern in WEIGHT_PATTERNS
        for path in component_root.glob(pattern)
        if path.is_file() and _is_candidate_weight_file(path)
    )
    shard_groups: dict[tuple[str, str, int], set[int]] = {}
    for path in weight_files:
        shard_match = _SHARD_NAME_RE.fullmatch(path.name)
        if shard_match is None:
            return []
        total = int(shard_match.group("total"))
        key = (
            shard_match.group("prefix"),
            shard_match.group("suffix"),
            total,
        )
        shard_groups.setdefault(key, set()).add(int(shard_match.group("part")))

    shard_missing: list[str] = []
    for (prefix, suffix, total), present_parts in sorted(shard_groups.items()):
        expected_parts = set(range(1, total + 1))
        if present_parts == expected_parts:
            return []
        shard_missing.extend(
            f"{prefix}-{part:05d}-of-{total:05d}{suffix}"
            for part in sorted(expected_parts - present_parts)
        )

    if index_missing:
        return sorted(set(index_missing))
    if shard_missing:
        return shard_missing
    return [WEIGHT_PATTERNS[0]]


def _is_candidate_weight_file(path: Path) -> bool:
    if path.suffix == ".safetensors":
        return True
    if path.suffix != ".bin":
        return False
    return path.name.startswith(("pytorch_model", "diffusion_pytorch_model", "model"))


def _missing_tokenizer_assets(
    tokenizer_root: Path,
    *,
    class_name: str | None = None,
) -> list[str]:
    """Require one vocabulary format that the configured tokenizer can load."""

    if (tokenizer_root / "tokenizer.json").is_file():
        return []

    normalized_class = (class_name or "").lower()
    if "cliptokenizer" in normalized_class:
        return [
            name
            for name in ("vocab.json", "merges.txt")
            if not (tokenizer_root / name).is_file()
        ]

    if "t5tokenizer" in normalized_class or "sentencepiece" in normalized_class:
        return [] if (tokenizer_root / "spiece.model").is_file() else ["spiece.model"]

    if any(
        (tokenizer_root / name).is_file()
        for name in ("spiece.model", "sentencepiece.bpe.model", "vocab.txt")
    ):
        return []
    if all((tokenizer_root / name).is_file() for name in ("vocab.json", "merges.txt")):
        return []
    return ["tokenizer.json|spiece.model|vocab.json+merges.txt|vocab.txt"]


__all__ = [
    "LOCAL_INSTALL_RUNTIMES",
    "STATUS_INVALID_CONFIGURATION",
    "STATUS_MISSING_FILES",
    "STATUS_NOT_RUNNING",
    "STATUS_READY",
    "STATUS_SCAFFOLD",
    "WEIGHT_PATTERNS",
    "ManifestLike",
    "ModelReadiness",
    "diffusers_pipeline_readiness",
    "evaluate_manifest_availability",
    "evaluate_manifest_payload",
    "evaluate_manifest_readiness",
    "evaluate_readiness",
    "kokoro_model_readiness",
    "llama_cpp_model_file",
    "llama_cpp_model_readiness",
    "missing_diffusers_files",
    "missing_transformers_files",
    "resolve_repo_path",
    "runs_on_this_machine",
    "supports_local_install",
    "transformers_model_readiness",
]
