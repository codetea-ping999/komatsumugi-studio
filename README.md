# KomaTsumugi Studio

**Turn a story into a video, one frame at a time.**

A local-first creative workspace for drafting stories, building storyboards, organizing reusable assets, and assembling MP4 videos. Start with the model-free workflow, then connect supported AI models as your project needs them.

![KomaTsumugi Studio concept illustration: a creative workspace by the sea](docs/assets/studio-concept.jpg)

*Concept illustration supplied for this project; not a Studio screenshot or generated output. Audio and 3D shown in the artwork are outside the v1.0 Stable workflow.*

[![CI](https://github.com/codetea-ping999/komatsumugi-studio/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/codetea-ping999/komatsumugi-studio/actions/workflows/ci.yml) [MIT License](LICENSE) · [Releases](https://github.com/codetea-ping999/komatsumugi-studio/releases) · [日本語](README.ja.md)

### Workspace example

![Actual Create workspace in Chrome](docs/assets/create-desktop.png)

*Actual Chrome rendering of the rc.7 development candidate (Windows, synthetic API data; no generation performed). [Mobile-width view](docs/assets/create-mobile.png). This is not a released build or a guarantee of all features.*

## Why KomaTsumugi?

- **One connected workflow.** Develop a story, create scene visuals, compare assets, and assemble an MP4 instead of manually moving files between tools.
- **Local by design.** The app runs on your computer, uses a local library, and disables remote providers by default.
- **Start without model weights.** Template stories, procedural storyboards, asset reuse, and MP4 assembly form a model-free starting workflow. Optional learned models require their own weights, runtime, and suitable hardware.

## How it works

```text
Project → Story → Storyboard → Library / Reuse → Assembly MP4
```

The Studio UI (displayed as **Creative AI Studio** inside the app) has five workspaces: Create, Library, Story, Compare, and Prepare. Japanese and English UI languages are available. Optional narration and music can be added separately.

![Architecture overview: stable core workflow and optional preview/experimental models](docs/assets/studio-architecture.svg)

## Quick start

Standard source setup targets macOS and Linux. Install Python **3.12** and Node.js **24 LTS** (see [Python version](.python-version) and [Node version](.nvmrc)), then run:

```bash
git clone https://github.com/codetea-ping999/komatsumugi-studio.git
cd komatsumugi-studio
./setup.sh
./scripts/start_studio.sh
```

The first setup installs dependencies; network access may be needed. To use a release archive instead, follow [installation from an artifact](docs/release/install-from-artifact.md). Its built Web UI runs via `./scripts/run_studio.sh` without Node.js at runtime.

**Platform notes:** Ubuntu is CI-tested and Apple Silicon macOS has been tested manually. The POSIX setup script does not support native Windows; use Linux under WSL2 for standard setup. Native Windows and desktop-shell development are not a general Windows installation or compatibility guarantee. See [installer design](docs/release/installer.md) and the [detailed reference](docs/reference.md).

## What is supported?

The v1.0 feature contract distinguishes these maturity levels:

| Status | Features |
| --- | --- |
| **Stable** | Runtime safety, single-lane job lifecycle, cooperative cancellation and restart reconciliation, scoped persistence; template stories, procedural storyboards, gallery/reuse, MP4 assembly |
| **Preview** | SDXL/SSD-1B image generation, variation/batch generation, feedback and quality metrics |
| **Experimental** | FLUX.1-dev, CogVideoX, MusicGen, external/local TTS and LLMs, semantic judge and optional providers |

The current development version is in [VERSION](VERSION). The published release and development branch are distinct; v1.1.0 is not yet a stable published release. The desktop shell and 3D development are outside the v1.0 stable contract. Restart reconciliation does not resume interrupted jobs; quality metrics are technical proxies, not an assessment of artistic or semantic fidelity. See the [detailed feature contract](docs/reference.md#v10-で約束する範囲) and [changelog](CHANGELOG.md).

Model weights are not bundled. Review [model installation](docs/model-download-guide.md) and each model's license (for example, FLUX.1-dev has non-commercial restrictions). Optional TTS requires a local package or separately running endpoint. The API is unauthenticated and binds to loopback by default; do not expose it without appropriate authentication. Only use trusted learned-runtime bundles, which may execute Python adapters.

## Documentation

- [Setup and troubleshooting reference](docs/reference.md)
- [Architecture](docs/architecture.md) · [Configuration](docs/configuration.md) · [Models](docs/model-download-guide.md)
- [Release runbook](docs/release/runbook.md) · [Git workflow](docs/git-workflow.md) · [Changelog](CHANGELOG.md)

## License

MIT for the application code: [LICENSE](LICENSE). Dependency notices: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Models retain their own licenses.
