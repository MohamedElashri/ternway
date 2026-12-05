# Developing Ternway

## Get started

Install Git, Node.js 24.15 or newer in the 24.x line, Make, and rustup. Rustup
selects the toolchain pinned in [rust-toolchain.toml](rust-toolchain.toml).

- **macOS** — Install the Xcode Command Line Tools with `xcode-select --install`.
- **Linux** — Install Zig 0.17.1 and the [Tauri system dependencies](https://v2.tauri.app/start/prerequisites/#linux).
  On Debian or Ubuntu, install these packages.

```sh
sudo apt install build-essential pkg-config curl openssh-client libgtk-3-dev \
  libwebkit2gtk-4.1-dev libayatana-appindicator3-dev libssl-dev libxdo-dev \
  librsvg2-dev patchelf
```

```sh
git clone https://github.com/MohamedElashri/ternway.git
cd ternway
make dev
```

`make dev` installs JavaScript dependencies and opens the desktop app with hot reload.

## Build and test

| Command | What it does |
| --- | --- |
| `make check` | Type-check and build the frontend, then check the Rust backend |
| `make test` | Run the frontend and Rust tests |
| `make build-debug` | Build a standalone debug binary at `src-tauri/target/debug/ternway` |
| `make help` | List the available targets |

Frontend code is in `src/app/` and Rust code is in `src-tauri/src/`.
The [CI workflow](.github/workflows/check.yml) shows how to run the loopback SSH tests.

## Release

Update the npm, Cargo, and Tauri versions and add a version entry to
[CHANGELOG.md](CHANGELOG.md). Push a matching `vX.Y.Z` tag to start the
[release workflow](.github/workflows/release.yml).
The workflow uses `TAURI_SIGNING_PRIVATE_KEY` and, for an encrypted key,
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Keep a backup of the signing key so
installed copies can verify future updates.
