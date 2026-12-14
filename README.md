# AetherVault Media

<div align="center">

![AetherVault Media](https://github.com/user-attachments/assets/7e06c1df-64e5-432f-8955-c7d7f95c328f)

**Your personal media library, local and under your control**

[![MIT License](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE.txt)
[![Rust](https://img.shields.io/badge/Backend-Rust-CE422B?logo=rust)](https://www.rust-lang.org/)
[![TypeScript](https://img.shields.io/badge/Frontend-TypeScript-3178C6?logo=typescript)](https://www.typescriptlang.org/)
[![Tauri](https://img.shields.io/badge/Framework-Tauri%202-FFC131?logo=tauri)](https://tauri.app/)

[Version française](README.fr.md) · [Features](#features) · [Installation](#installation) · [Architecture](#architecture) · [Contributing](#contributing)

</div>

---

## Overview

**AetherVault Media** is a desktop multimedia application for organizing and browsing a personal library from your own device. It combines a React interface with a Rust/Tauri backend and stores application data locally.

- Library for movies, TV shows, anime, documentaries, and reading content
- Profiles and playback progress tracking
- Video, audio, and digital reading players
- Encrypted private vault
- Configurable metadata enrichment through external services
- Cross-platform support: Windows, macOS, and Linux

**Application version: 0.8.7**

[Project website](https://spectglak-ui.github.io/aethervault-website/#/) · [Technical documentation](docs/AetherVault-Media-Documentation-Technique.md) · [Changelog](CHANGELOG.md)

<img width="1914" height="1032" alt="AetherVault Media screenshot" src="https://github.com/user-attachments/assets/5f57929d-74e4-4baf-8b9d-9108865f2f29" />

## Features

### Library and discovery

- Categories and collections for media and reading content
- Detection and organization of seasons, episodes, volumes, and chapters
- Search with filters and smart collections
- Folder importing and monitoring to detect new files
- Metadata and artwork from online or local sources

### Playback

- Video playback powered by libmpv with hardware acceleration where available
- Audio playback and digital reading formats
- [FxSound](https://github.com/fxsound2/fxsound-app) is recommended on Windows for an enhanced listening experience
- Resume playback and profile-based progress tracking
- Separate player window and picture-in-picture support where available

> Some video features depend on libmpv and platform capabilities. See [Prerequisites](#prerequisites).

### Privacy and security

- Local desktop application with no mandatory service account
- Private vault encrypted with Argon2id and AES-256-GCM
- GPS metadata is excluded from processed EXIF image data
- Online metadata services require connectivity only when used

## Prerequisites

- **Rust** 1.77 or newer
- **Node.js** 20 LTS or newer
- **pnpm** 9 (`corepack enable` can enable it)
- Tauri's native build tools for your system: [Windows](https://v2.tauri.app/start/prerequisites/#windows), [macOS](https://v2.tauri.app/start/prerequisites/#macos), or [Linux](https://v2.tauri.app/start/prerequisites/#linux)

For full video playback, install a compatible **libmpv** build. During development, place the binary in `apps/desktop/src-tauri/libs/`: `libmpv-2.dll` on Windows, `libmpv.dylib` on macOS, or `libmpv.so` on Linux.

## Installation

From the repository root:

```bash
pnpm install
pnpm dev
```

`pnpm dev` launches the Tauri application in development mode with frontend hot reload.

To compile the application and create the installers configured for your platform:

```bash
pnpm build
```

Configured distribution formats are NSIS for Windows, DMG for macOS, and DEB/AppImage for Linux. Artifacts are generated in `apps/desktop/src-tauri/target/release/bundle/`.

## Architecture

The repository is a pnpm monorepo:

```text
aethervault-media/
├── apps/
│   └── desktop/
│       ├── src/                 # React and TypeScript interface
│       └── src-tauri/           # Rust/Tauri application and backend
├── packages/
│   ├── shared-types/            # Shared types
│   └── ui-kit/                  # Reusable interface components
├── docs/                        # Technical documentation
└── pnpm-workspace.yaml
```

| Area | Technologies |
|---|---|
| Interface | React 18, TypeScript 5, Vite 5 |
| Desktop application | Tauri 2, Rust 2021 |
| Data | Embedded SQLite |
| Dependency management | pnpm 9 workspaces |

## Documentation

[Technical documentation](docs/AetherVault-Media-Documentation-Technique.md) describes the architecture, technical choices, and roadmap. Version changes are recorded in the [changelog](CHANGELOG.md).

## Contributing

Contributions, bug reports, and suggestions are welcome. Before proposing a change, review the technical documentation and open an [issue](https://github.com/spectglak-ui/aethervault-media/issues) to discuss significant changes.

## License

AetherVault Media is distributed under the [MIT License](LICENSE.txt). Some dependencies, including libmpv, may have their own licenses; consult the technical documentation for details.

<div align="center">

**Built with Rust, TypeScript, and ❤️**

Maintained by [@spectglak-ui](https://github.com/spectglak-ui)

</div>
