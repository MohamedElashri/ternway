# Ternway

**Your machines. One workspace.**

[![Leave a tip on Ko-fi](https://img.shields.io/badge/Ko--fi-Leave%20a%20tip-913F51?style=for-the-badge&logo=ko-fi&logoColor=white)](https://ko-fi.com/melashri)

<p align="center">
  <img src="docs/branding/ternway/release-banner.svg" width="480" alt="Ternway — Your machines. One workspace.">
</p>

[![Release](https://img.shields.io/github/v/release/MohamedElashri/ternway?include_prereleases&sort=semver)](https://github.com/MohamedElashri/ternway/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A desktop terminal for local and remote development on Linux and macOS, built with Rust and
Tauri 2. The Hosts screen brings together your saved connections, workspaces, and local terminal.
Connected workspaces include SSH terminals, files, services, containers, and logs.

The [user guide](USER_GUIDE.md) covers everything in detail, and the [changelog](CHANGELOG.md)
lists what each release adds.

## Install

**Linux and macOS:**

```sh
curl -fsSL https://raw.githubusercontent.com/MohamedElashri/ternway/main/install.sh | sh
```

The script picks the right package (`.deb`, `.rpm` or AppImage on Linux, the `.dmg` for your Mac's
architecture), verifies it against `SHA256SUMS.txt` and installs it. Set `TERNWAY_VERSION=v0.2.1`
to pin a release.

**Manual download:** get the package for your platform from the
[releases page](https://github.com/MohamedElashri/ternway/releases).

| Platform | Package |
|---|---|
| macOS Apple Silicon / Intel | `.dmg` for your architecture |
| Linux x86_64 / ARM64 | `.deb`, `.rpm` or `.AppImage` |

> [!NOTE]
> **macOS:** packages are ad-hoc signed and are not notarized by Apple. If macOS blocks the
> first launch, use **System Settings → Privacy & Security → Open Anyway** after reviewing
> the download. See [Apple's instructions](https://support.apple.com/102445).
> The installer checks download checksums and signature integrity; in-app updates verify
> Ternway's updater signature. These checks do not provide Apple Developer ID verification.

## Development

Requires Node.js 24, the pinned Rust toolchain, Zig 0.17.1 on Linux, and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
make dev      # run the app with hot reload
make test     # frontend and backend tests
make build    # release packages for this OS
make help     # list every target
```

See the [developer guide](DEVELOPER_GUIDE.md) for dependencies, architecture and releasing.

## Support

Tips are optional and help maintain the project.

**[Leave a tip on Ko-fi](https://ko-fi.com/melashri)** · [Project website](https://melashri.net/software/ternway/)

## License

[MIT](LICENSE). Bundles JetBrains Mono under the
[SIL Open Font License](licenses/JetBrainsMono-OFL.txt).

## Updates

Use **Ternway → Check for updates…** on macOS, **Help → Check for updates…** on Linux,
or the button in **About Ternway**. Settings → Updates and the command palette offer the
same flow: check GitHub releases, read the release notes, download and install a signed update,
then choose **Restart to finish** when you’re ready. A workspace reminder stays visible after
installation until you restart. Restarting ends active terminal sessions. Source and development
builds link to release downloads instead of replacing themselves.

## About Ternway

Open **Settings → About → About Ternway** for version/build details, project links, credits
and license information. On macOS, **Ternway → About Ternway** opens the same page.

### OpenSSH configuration

Import aliases as **OpenSSH config** connections to keep routing, authentication and advanced
rules linked to the source file. They open in Ternway's terminal using the system SSH client.
Files and tunnels share the authenticated OpenSSH connection. Managed connections also provide server administration tools.
[Compatibility details](docs/OPENSSH.md).
