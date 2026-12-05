<p align="center">
  <img src="src-tauri/icons/icon.png" width="112" height="112" alt="Ternway’s folded tern app icon">
</p>

<h1 align="center">Ternway</h1>

<p align="center"><strong>A desktop workspace for SSH, local shells, and remote files.</strong></p>

<p align="center">
  <a href="https://github.com/MohamedElashri/ternway/actions/workflows/check.yml"><img src="https://github.com/MohamedElashri/ternway/actions/workflows/check.yml/badge.svg?branch=main" alt="macOS and Linux checks on main"></a>
  <a href="https://github.com/MohamedElashri/ternway/actions/workflows/native-gui.yml"><img src="https://github.com/MohamedElashri/ternway/actions/workflows/native-gui.yml/badge.svg?branch=main" alt="Native Linux GUI checks on main"></a>
  <a href="https://github.com/MohamedElashri/ternway/releases/latest"><img src="https://img.shields.io/github/v/release/MohamedElashri/ternway?label=latest%20release" alt="Latest stable GitHub release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license"></a>
</p>

Ternway runs on Linux and macOS. Open local shells and SSH sessions, browse and edit files over SFTP, and inspect services, containers, and logs.

[Download](https://github.com/MohamedElashri/ternway/releases/latest) · [Developer guide](DEVELOPER_GUIDE.md) · [Changelog](CHANGELOG.md)

[![Ternway’s Graphite workspace with a live SSH terminal above the local and remote SFTP panes](screenshots/workspace-dark.png)](screenshots/workspace-dark.png)

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/MohamedElashri/ternway/main/install.sh | sh
```

The installer selects a package for your system and verifies its checksum. For manual installation, choose a macOS DMG or a Linux DEB, RPM, or AppImage from the [latest release](https://github.com/MohamedElashri/ternway/releases/latest).

macOS builds are ad hoc signed. If Gatekeeper blocks first launch, use **System Settings → Privacy & Security → Open Anyway**. [Apple’s instructions](https://support.apple.com/102445)

## Screenshots

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="screenshots/hosts-light.png"><img src="screenshots/hosts-light.png" alt="Daylight Hosts screen with saved workspaces, host groups, and starred connections"></a><br>
      <strong>Hosts and workspaces</strong>
    </td>
    <td width="50%" valign="top">
      <a href="screenshots/split-terminals.png"><img src="screenshots/split-terminals.png" alt="Two SSH panes showing running services and recent gateway logs side by side"></a><br>
      <strong>Split SSH terminals</strong>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="screenshots/server-monitor-dark.png"><img src="screenshots/server-monitor-dark.png" alt="Server Monitor showing four watched hosts, recent check history, and filesystem details"></a><br>
      <strong>Server Monitor</strong>
    </td>
    <td width="50%" valign="top">
      <a href="screenshots/snippets-light.png"><img src="screenshots/snippets-light.png" alt="Saved shell commands with a parameterized service check selected for the Edge Gateway"></a><br>
      <strong>Command snippets</strong>
    </td>
  </tr>
</table>

## Development

After installing the prerequisites, run these from the checkout.

```sh
make dev
make test
```

See the [developer guide](DEVELOPER_GUIDE.md) for setup and build commands.

## License

[MIT license and third-party credits](LICENSE) · [Project website](https://melashri.net/software/ternway/) · [Ko-fi](https://ko-fi.com/melashri)
