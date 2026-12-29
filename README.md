# KomaTsumugi Studio

**Turn a story into a video, one frame at a time.**

A local-first creative workspace for drafting stories, building storyboards, organizing reusable assets, and assembling MP4 videos. Start with the model-free workflow, then connect supported AI models as your project needs them.

![KomaTsumugi Studio concept illustration: a creative workspace by the sea](docs/assets/studio-concept.jpg)

*Concept illustration supplied for this project; not a Studio screenshot or generated output. Audio and 3D shown in the artwork are outside the v1.1.0 supported workflow.*

[![CI](https://github.com/codetea-ping999/komatsumugi-studio/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/codetea-ping999/komatsumugi-studio/actions/workflows/ci.yml) [MIT License](LICENSE) · [Releases](https://github.com/codetea-ping999/komatsumugi-studio/releases) · [日本語](README.ja.md)

## Made with KomaTsumugi Studio

![Ten images generated in the Studio: a harbour town, a girl with a lantern, a sunrise above the clouds, a fox, a flying whale, a paper-cut lighthouse, a woodblock-style sea, a storm, a library in a tree and a lighthouse in a bottle](docs/assets/showcase-gallery.jpg)

*Images: Animagine XL 4.0 and SDXL, re-drawn at about 2000 px with SDXL image-to-image.*

![Short film: a girl in a yellow raincoat carries a lantern to a dark lighthouse](docs/assets/showcase-film.gif)

*A 28-second short, shown here at double speed: generated images and one generated clip, joined into an MP4 by the Studio's assembly step.*

| ![Waves below a lighthouse at sunset](docs/assets/showcase-lighthouse.gif) | ![A sea of clouds at sunrise](docs/assets/showcase-clouds.gif) |
| --- | --- |

*Text-to-video: CogVideoX-2B.*

Everything above was generated locally with v1.1.0 (plus the local-LLM fix from #621) on one Windows PC (WSL2, GeForce RTX 3090 24 GB). These are picks from several attempts, and results depend on the model, settings and hardware. The models used are [Experimental](#what-is-supported) in v1.1.0, are not bundled, and have their own licences.

### The Studio itself

![Library workspace in v1.1.0 showing the generated images](docs/assets/library-en.jpg)

*The v1.1.0 Library in Chrome, showing the works above. Earlier rc.7 views with synthetic data: [Create](docs/assets/create-desktop.png), [mobile width](docs/assets/create-mobile.png).*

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

v1.1.0 supports macOS on Apple Silicon. Install Python **3.12** and Node.js **24 LTS** (see [Python version](.python-version) and [Node version](.nvmrc)), then run:

```bash
git clone https://github.com/codetea-ping999/komatsumugi-studio.git
cd komatsumugi-studio
./setup.sh
./scripts/start_studio.sh
```

The first setup installs dependencies; network access may be needed. To use a release archive instead, follow [installation from an artifact](docs/release/install-from-artifact.md). Its built Web UI runs via `./scripts/run_studio.sh` without Node.js at runtime.

**Platform notes:** v1.1.0 was checked on an Apple Silicon Mac. Windows is experimental and only through [WSL2](docs/release/install-wsl2.md); the final release candidate (rc.10) was checked on one Windows PC (RTX 3090 24GB). The showcase above was made later on the same PC. Intel Macs, Linux desktops and native Windows are not supported (Ubuntu runs the tests in CI only). See [installer design](docs/release/installer.md) and the [detailed reference](docs/reference.md).

## What is supported?

v1.1.0 distinguishes these maturity levels:

| Status | Features |
| --- | --- |
| **Supported** (Apple Silicon Mac) | Runtime safety, single-lane job lifecycle, cooperative cancellation and restart reconciliation, scoped persistence; template stories, procedural storyboards, gallery/reuse, MP4 assembly |
| **Preview** | SSD-1B images, MusicGen Small music (non-commercial weights) |
| **Experimental** | WSL2, SDXL, Animagine XL, FLUX.1-dev, LoRA, other MusicGen models, CogVideoX, TTS, local LLMs, basic 3D shapes, variation/batch generation, feedback and quality metrics, semantic judge, desktop shell |

The latest stable release is [v1.1.0](https://github.com/codetea-ping999/komatsumugi-studio/releases/tag/v1.1.0). The `main` branch can contain unreleased work, listed under Unreleased in the [changelog](CHANGELOG.md). Restart reconciliation does not resume interrupted jobs; quality metrics are technical proxies, not an assessment of artistic or semantic fidelity. See the [detailed feature contract](docs/reference.md#v110-で約束する範囲) and [changelog](CHANGELOG.md).

Model weights are not bundled. Review [model installation](docs/model-download-guide.md) and each model's license (for example, FLUX.1-dev and MusicGen have non-commercial restrictions). Optional TTS requires a local package or separately running endpoint. The API is unauthenticated and binds to loopback by default; do not expose it without appropriate authentication. Only use trusted learned-runtime bundles, which may execute Python adapters.

## Documentation

- [Setup and troubleshooting reference](docs/reference.md)
- [Architecture](docs/architecture.md) · [Configuration](docs/configuration.md) · [Models](docs/model-download-guide.md)
- [Update, move or uninstall](docs/release/manage-studio.md) · [Release runbook](docs/release/runbook.md) · [Git workflow](docs/git-workflow.md) · [Changelog](CHANGELOG.md)

## License

MIT for the application code: [LICENSE](LICENSE). Dependency notices: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Models retain their own licenses.
