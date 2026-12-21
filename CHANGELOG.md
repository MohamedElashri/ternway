# Changelog

## 0.8.4 - 2026-12-21

- Search for a terminal pane by its host, profile, or reported directory. Open Terminal, Files, or Dock Files from the command palette.
- Type `ssh user@host:port` in the command palette to start an ad hoc SSH session.
- Enter a folder path directly from either Files pane, and keep Terminal Find focused while a docked server view refreshes.
- Match the app's background and text colors in the terminal by default, including when the system appearance changes. Keep explicit terminal themes and color overrides.
- Put the terminal theme and font controls first in Settings. Choose a built-in or Ghostty theme, open individual color overrides as needed, and manage profiles in Profiles & files.
- Keep the custom theme field open while switching Terminal settings sections, preserve open pickers and keyboard focus during config reloads, and report unavailable themes next to Save.
- Keep Terminal, Files, and Dock Files in the same toolbar. Switch to either full view without restarting the shell.
- Move dock placement to the workspace toolbar and resize the split with the arrow keys. Keep terminal controls and Find reachable in short windows, including while Files loads.
- Keep the docked terminal inside its pane at maximum zoom while Files loads.
- Connect to a saved host with one click. Open host actions with right-click, Shift+F10, or the actions button.
- Keep host actions in view in short windows.
- Label Hosts in the compact header and Transfers in the desktop toolbar. Keep open menus available during automatic Processes and Network updates.
- Keep workspace tabs and their Close buttons reachable as interface text grows. Keep workspace menus open while file listings and other background requests finish.
- Keep file and server table actions visible while scrolling horizontally. Keep editor Save and Transfers controls above the scrolling content.
- Clarify file selection transfers and Docker create and inspect actions. Show which Logs source is selected.

## 0.8.3 - 2026-12-18

- Keep Manage and Utilities button borders and labels visible at larger interface text sizes.
- Keep workspace navigation, Settings, connection forms, and tool actions visible in narrow windows and docked panes.
- Keep Files path buttons clear of scrollbars and let remote file actions wrap without covering controls.
- Keep workspace buttons visible during background operations and notifications.
- Wrap long FTPS hostnames and paths so Upload and Refresh stay reachable.
- Keep FTPS controls in place when transfer notifications appear or expire.
- Enable the RD Gateway option immediately when switching Remote Desktop to RDP.
- Fit the command palette and server controls in short windows at higher zoom.
- Name icon-only Docker and server tool actions for keyboard and screen-reader users.

## 0.8.2 - 2026-12-17

- Make Manage, Utilities, Dock Files, and connection recovery actions easier to see.
- Improve keyboard focus and button contrast in light, dark, and dimmed themes.
- Update the desktop runtime and bundled SSH dependencies.

## 0.8.1 - 2026-12-05

- Collapse and resize the connection list. Host actions open next to the selected card.
- Reorganize Terminal settings and import Ghostty preferences into Ternway's own configuration.
- Speed up host and file searches, file listings, and Server Monitor. Reduce idle remote desktop polling.
- Refresh the app icon, add a README screenshot gallery, and simplify the developer guide and license credits.

## 0.8.0 - 2026-12-04

- Refresh Hosts and the workspace with native menus, visible Preferences, and new light and dark defaults that also apply on upgrade.
- Add a server monitor with watched hosts and thresholds, plus searchable command snippets.
- Add built-in Mosh, Eternal Terminal launch, tmux session controls, multi-host splits, and X11 forwarding. Expand SSH key support with Ed448, OpenSSH certificates, and FIDO2 identities.
- Browse SFTP side by side, edit remote text in place, preview and sync folders, and connect over FTPS.
- Open VNC, RDP, and Proxmox consoles in Ternway. RDP supports RD Gateway, up to four displays, remote audio, and two-way text clipboard.

## 0.7.0 - 2026-12-03

- Redesign the workspace, tabs, connection library, and Settings. Add a workspace home, bulk tab closing, 20 new themes, and custom palettes.
- Organize connections in separate libraries with inherited folder defaults, selected-folder Git sync, and Tailscale peer import.
- View saved host details, Docker and Compose resources, Proxmox guests, and Kubernetes pods.
- Add file history, bookmarks, VS Code integration, reusable scripts, and shortcuts for web services, remote desktops, and workspaces.
- Keep terminal tabs usable after a cancelled SSH reconnect and improve search in large connection libraries.

## 0.6.3 - 2026-12-02

- Give terminals more room with a compact server header, clearer tabs and split focus, and simpler connection rows.
- Add sticky headers to Files, Processes, and Ports. Preview light and dark themes before applying them.
- Fix Linux window and Quick Terminal sizing. Detect silent SSH outages and improve IPv6 and bastion reliability.

## 0.6.2 - 2026-12-02

- Choose installed interface fonts, text size, density, and motion in Appearance.
- Follow the system theme with separate light and dark presets.
- Add searchable connection labels and accent colors to the library and workspace tabs.
- Fix preference saves across windows, rapid theme changes, and zoom resets.

## 0.6.1 - 2026-12-01

- Restore terminal output when switching back to an idle tab.
- Use the system font by default and choose the app font in Settings → Appearance.

## 0.6.0 - 2026-12-01

- Open SSH connections in Terminal, with clearer workspace tabs and direct access to Files, Overview, Logs, and Tools.
- Simplify the connection form and library, and add Ternway Dark and Light themes.
- Manage transfers from any workspace with a shared drawer for progress, pause, retry, and history.
- Speed up Settings and large lists. Keep the file filter caret and terminal menu focus during updates.

## 0.5.4 - 2026-11-23

- Keep the Ko-fi tip visible in the headers of both About views, including while scrolling.
- Add a README badge and point project links to the main software catalog.

## 0.5.3 - 2026-11-23

- Refresh About with project links and an optional Ko-fi tip link.

## 0.5.2 - 2026-11-22

- Refresh the workspace and Settings on macOS and Linux, with a new Ternway icon.
- Fix duplicate macOS window controls and add Command-comma for Settings.
- Improve contrast in all built-in light terminal themes and make scrollback search easier to read.

## 0.5.1 - 2026-11-18

- Rebuild SSH import around file selection and a clear review of connections to add or update.
- Put new imports in the existing Default folder, with optional folder selection.
- Refresh imported connections from edited SSH configs without duplicating them or changing their original connection type.
- Preserve connection IDs, names, folders, tags, notes and applicable password providers during refresh.
- Reset linked shared sessions on explicit refresh so subsequent connections use the current SSH config.

## 0.5.0 - 2026-11-18

- Add GUI controls for terminal settings, profiles and includes, with config-file persistence and protection against external edit conflicts.
- Support the 14 previously ignored terminal preferences for windows, clipboard access, selection timing, underline position and automatic updates.
- Import a whole SSH config or choose hosts, with file browsing, search, duplicate previews, progress and retry.
- Make connection dragging and folder edits responsive without rebuilding terminals or rescanning SSH files for every move.
- Preserve rapid organization changes, handle cancelled drags and validate folder subtree changes atomically.
- Collapse and resize the connection and tools sidebars independently, with saved widths, keyboard controls and compact layouts.
- Reuse connection rows during search, load closed folders on demand and preserve the library across view changes.
- Repaint changed terminal rows, preserve accessibility rows and index search highlights before drawing.
- Reuse unchanged native terminal search results and avoid loading every connection for background tunnel checks.
- Batch database schema setup to reduce startup disk synchronization while preserving transactional migration and backup recovery.
- Keep terminal clipboard requests ordered and bound to the originating session, with access denied by default.

## 0.4.1 - 2026-11-17

- Restore native Linux window controls and edge resizing, with a single title bar.
- Remove duplicate Ternway branding from the Linux sidebar and reclaim the extra header space.

## 0.4.0 - 2026-11-17

- Switch from xterm.js to native libghostty-vt.
- Organize connections with draggable sidebar folders and a renameable default folder.
- Close local sessions and improve tabs, buttons and Settings layout.
- Fix terminal input and rendering, search, copy, inline images and Wayland clipboard support.
- Fix startup sizing and zoom, and clarify update progress and restart.

## 0.3.2 - 2026-11-17

- Give each Settings section its own page with persistent navigation.
- Add GitHub Dark/Light defaults and eight coordinated workspace/terminal presets.
- Remove redundant OpenSSH terminal status explanations.
- Reconnect live or disconnected sessions in the same terminal tab and split pane.
- Save a custom connection order and organize connections in persistent nested folders.

## 0.3.1 - 2026-11-07

- Reduce the header space above remote terminal sessions.
- Fix copying command output that has no final newline.
- Fix terminal tabs getting stuck when a drag ends outside the tab bar.
- Keep remote tools available after an SSH terminal exits.

## 0.3.0 - 2026-11-06

- Add native OpenSSH connections, password prompts and external password-provider references.
- Add saved workspaces, resumable transfers, connection backups and safer restart recovery.
- Improve terminal behavior, credential privacy, SSH imports and remote tools.
- Fix transfer pausing, file permissions, cron parsing, system reporting and lost connection drafts.
- Make update checks easier to find and support free ad-hoc-signed macOS builds.

## 0.2.1 - 2026-11-05

- Organized Settings into sections, with About last.
- Fixed SSH import readability in dark mode and dialog rendering on macOS.

## 0.2.0 - 2026-11-05

- Added Ternway branding and an About page.
- Added SSH config import, connection groups and a clearer connection library.
- Added reusable identities using the standard SSH-agent protocol, with system or custom sockets.
- Fixed Bash 3.2 command markers and SSH-agent socket handling.

Known issue: 1Password signing can still stall in the packaged macOS app.

## 0.1.0 - 2026-10-25

First release, for Linux (x86_64, ARM64) and macOS (Apple Silicon, Intel).

### Terminal

- Opens into your login shell on a local PTY, with tabs, splits, pane zoom and a tab strip you
  can reorder, rename and close with the middle button.
- Ghostty's keybindings on Linux and iTerm2's on macOS, changeable with `keybind =` lines.
- Configuration in Ghostty's format (`~/.config/ternway/config`), which includes your Ghostty
  config, reloads on save and supports profiles, including per-host profiles for SSH tabs.
- Shell integration for zsh, bash and fish, locally and over SSH: exit status marks, prompt
  jumping, copying the last command's output, new panes in the current directory, and
  notifications when long commands finish.
- Quick (drop-down) terminal with a global hotkey or `ternway --toggle-quick`.
- Clickable URLs and `file:line` paths that open in your editor, inline images (sixel and iTerm2),
  triggers, broadcast input, paste history, completion from pane output, and session restore.
- Dracula and Alucard themes and bundled JetBrains Mono.

### Servers

- SSH with passwords, keys, SSH config import and jump hosts; host keys checked against
  `known_hosts`; secrets kept in an encrypted vault behind a master password.
- System overview, processes, systemd services, logs, ports, files over SFTP, disk usage, Docker
  and Podman, Compose, cron, packages, users, SSH keys, firewall rules and SSH tunnels.
- Server terminals docked beside the other views, and remote files edited in your local editor.

### Updates

- Settings → Updates (or "Check for updates" in the command palette) checks GitHub when you ask,
  shows the release notes, and installs a signed update with one click. AppImage, `.deb`, `.rpm`
  and macOS installs update in place.
- `install.sh` installs the right package for your system and verifies its checksum.
