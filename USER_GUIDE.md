# Ternway user guide

## What it does

- Opens a local shell on launch: your login shell on a real PTY, with native libghostty-vt rendering.
- Connects to servers with password or private-key authentication, including SSH config import and
  bastion (ProxyJump-style) routes.
- Stores passwords, key passphrases and sudo credentials in an encrypted local vault protected by a
  master password.
- Verifies SSH host keys against `known_hosts`, showing fingerprints before trusting a new or changed key.
- Shows CPU, memory, disks, network interfaces, uptime and load.
- Manages processes, systemd services, logs, listening ports and active connections.
- Browses and edits files over SFTP, including uploads, downloads, permissions, ownership and
  recursive transfers.
- Explores disk usage, inode pressure, large files and directories, Docker storage and `/var/log`.
- Works with Docker and Podman containers, images, volumes, networks, logs, statistics and exec shells,
  and with Docker Compose projects.
- Manages crontabs, APT packages, users and groups, SSH authorized keys, and UFW or firewalld rules.
- Saves commands, keeps local server notes, and runs local, remote or SOCKS5 SSH tunnels.

Remote features detect what each server supports instead of assuming a distribution or init system.

## Workspace navigation

The native **File**, **Edit**, **View**, **Window**, and **Help** menus are available
above the workspace on Linux and in the system menu bar on macOS. On Linux, open
**Edit → Preferences** or press **Ctrl+,**. **Help → About Ternway** shows the build
information. On macOS, **Ternway → Settings** (**⌘,**) and **Ternway → About Ternway**
live in the application menu. The labeled button beside Transfers opens the same settings
from the workspace.

Click **Ternway** to open workspace home and find local shells, saved layouts,
favorites, and recent connections. Home keeps open tabs and sessions available.
The command bar finds hosts, tabs, and commands. Settings and Transfers sit
beside it. Open workspaces have their own tab strip, and an SSH workspace puts
its host details and server tools directly below it.

## Organizing connections

Use **+** at the top of Connections to add a host. The connection form shows fields for the
selected authentication method. **Save connection** adds the entry to your library.
**Save & test** opens the SSH workspace after saving. The connection’s **…** menu has
actions for editing, duplicating, opening a second workspace and moving the entry to a folder.
Use **Active** to see connected hosts and **Starred** to see favorites. Search narrows the
selected filter.

Drag connections to change their order or drop them onto a folder heading to move them.
Drag folder headings to reorder folders at the same level. The default folder stays first.
With a connection or folder focused, **Alt+↑/↓** moves it using the keyboard.

Use **+** beside a folder heading to create a folder or subfolder. Click a folder’s name for
**Rename** and **Delete folder**. The permanent default folder can be renamed and cannot be
deleted. New connections go there unless you choose another folder; deleting a folder moves
its connections and its subfolders’ connections back to the default folder.

Empty folders are kept. Existing groups appear as folders automatically. Names, membership and
ordering are saved across restarts, shared between windows and included in library backups.

### Folder defaults

Click a folder’s name and choose **Defaults…** to set an SSH username, SSH agent
identity, jump host, or connection label and accent. Each subfolder can override
individual settings from its parent. Choose **Direct connection** to clear an
inherited jump host for a subtree. The permanent **Default** folder applies its
settings to connections without a named folder.

Choose **Add connection** from the folder menu to start with its defaults. In the
connection editor, open **Folder, tags and notes** and use **Follow folder defaults**
to choose which settings to inherit. Clear a checkbox to enter a connection-specific
value. Existing connections keep their settings until you enable inheritance.
Username defaults apply to password and private-key connections. SSH agent identities
supply their own username. OpenSSH-linked connections can inherit the label and accent.
Changes to inherited SSH routing disconnect affected sessions.

### Separate connection libraries

Open the Connections menu and choose **Connection libraries…**, then **New library**.
Give it a name such as Work, Personal, or Lab. Each library has its own connections,
folder defaults, SSH identities, encrypted credential vault, Git sync preferences,
saved workspaces, and transfer queue. Existing data stays in the original **Default**
library. You can rename any library.

Choose **Switch** beside a library to save the current window layouts and restart
Ternway in the selected library. The vault in the selected library has its own
master password. SSH host trust still uses your operating system user’s known-hosts
file. Library backups export the active library.

## Importing and refreshing SSH connections

Open **…** beside **Connections**, choose **Import SSH config**, and select a file (usually
`~/.ssh/config`), and choose **Review connections**. Included files are read as well.
Reviewing or importing does not connect to hosts or execute configured commands.

The review offers **Add new**, **Update imported**, and **Add & update**. Check individual
connections, use **Select all hosts** for the whole file, or search and use **Select shown**.
Git service aliases are available but are not selected automatically.

New connections go into the permanent **Default** folder, including when you have renamed
that folder. You can choose another destination or create a folder. Updates preserve existing
connection IDs, names, folders, tags, notes and favorites.

After editing your SSH config, open the same file again or choose **Reload file** in the
review. Previously imported hosts are recognized by file, alias and connection type. Choose
**Update imported** and save the selection. Hosts removed from the file stay in your library.
Updating may disconnect active sessions so subsequent connections use refreshed settings.

Under **Connection options**, new connections use OpenSSH configuration when connecting by
default. **Copy settings into Ternway** creates a managed copy of supported host, username,
port and key settings. Existing imports retain their original connection type when updated;
copying a changed file does not create a second linked connection for the same import.

## Host details

Open **Host details** from a connection’s menu in the library or the information button in
its workspace header. Ternway stores the last observed hostname, OS, kernel, architecture,
CPU cores, memory, and IPv4 and IPv6 addresses. The panel groups internal, public, and
Tailscale addresses and lets you copy them. The library shows a short summary and can be
searched by detected hostname, OS, or IP address.

Ternway collects details over SSH after a successful connection. The saved observation stays
available offline. Use **Refresh details** to update it immediately. For OpenSSH profiles,
refreshing uses an authenticated terminal with connection sharing enabled.

**Check public IP** makes an HTTPS request from the remote host to [ipify](https://www.ipify.org/).
Use it to see the outbound address of a host behind NAT or a VPN. Ternway records it separately
from the host’s reported addresses. Automatic collection does not contact ipify.

## Importing Tailscale devices

In the **Connections** menu, choose **Import Tailscale devices**. Ternway reads the peer list
from the local Tailscale client after you sign in and connect. Select devices, choose a folder,
and optionally enter a remote SSH username. The import prefers MagicDNS names when enabled
and uses a Tailscale IP address otherwise. Connections that already use a device’s name or
address stay as they are.

Imported devices open through OpenSSH with the authentication configured for that target.
Use **Refresh devices** after making changes in the active tailnet.

## Workspaces and tabs

A fresh Ternway window opens to **Hosts**. Choose **Local terminal** to start a local shell,
or select a saved host and choose **Connect** to open its workspace in **Terminal**.
The top row switches between workspaces. The tabs inside Terminal switch between that
workspace’s shells. For a connected managed host, use **Files**, **Overview** and **Logs**
directly from the host header. **Tools** groups processes, services, containers, tunnels
and the other server views. Unsupported tools show a reason in the menu.

Use **Search commands** in the top bar to find a command, saved host or open shell.
**Transfers** opens the shared transfer queue while you keep working in the current view.

Open **Hosts** from the sidebar or the Ternway mark to browse the library while sessions
stay open. Select a host card for its connection and file actions. Use **Select hosts**
and **Open in splits** to open two to four hosts in one terminal layout. Each pane
identifies its host. The workspace’s Files and server tools use its first host.
**Quick connect** opens a one-off session with the system SSH client.

Use the terminal’s **Terminal actions** menu to list, create or attach tmux sessions on
the current host. Closing the tmux pane detaches the client. Reconnecting a tmux pane
reattaches by its exact session name. **Open in Eternal Terminal**
uses the local `et` client and an `etserver` listening on TCP 2022 on the remote host.
ET uses the system SSH client for authentication.
**Mosh** opens a built-in client from Hosts or the Terminal actions menu. The host needs
`mosh-server`, and the client needs direct UDP reachability on ports 60000–61000, even
when the SSH login goes through a jump host. For OpenSSH aliases, establish a shared
Ternway terminal first so Mosh can reuse its authenticated connection.
**Open X11 shell** starts an OpenSSH session with untrusted X11 forwarding. Launch an X
program from that shell to show its window on your local X server. On macOS, start XQuartz
first. Through a jump host, use an OpenSSH alias with `ProxyJump`.

Close any local terminal with its **×**, including the last one. Ternway leaves an empty terminal
workspace until you choose **New terminal**. The **×** on the **Local** workspace closes all its
local tabs and splits, with confirmation when jobs are running. Reopen it using the **+** menu in the workspace bar or **Local shells** in command search. Saved layouts remember
when Local is closed.

Right-click a workspace or terminal tab, or press **Shift+F10** while it has keyboard focus,
to open its actions. You can close that tab, the other tabs, tabs to its left or right, or
all tabs in that strip. The arrow button beside **+** opens actions for the active tab and lists open tabs.
Closing terminal tabs only affects their workspace. Closing a workspace tab also closes its
terminal tabs.

Use **←/→**, **Home** and **End** to navigate the focused tab strip. Press **Delete** or
middle-click to close a tab. Press **F2** or double-click the title to rename a remote workspace
or terminal tab. Drag tabs to reorder them. Local stays first among workspaces.

The terminal uses **native libghostty-vt**, with Rust managing PTYs and SSH. Ghostty-style
configuration and keybindings are supported.

## Git library sync

Open **Git library sync** from the Connections menu. Enter a private Git repository
URL and one folder path per line. Each path includes its subfolders. **Include the
default folder** selects ungrouped connections. Git uses the local Git client's
configured authentication. Sync writes to the dedicated `ternway-library` branch.

Choose **Review changes** and resolve each difference before applying it. Ternway
shares names, SSH endpoints, folders, tags, and favorites. A difference that would
change the SSH route of an existing local connection can be skipped or resolved by
publishing the local route. Credentials and notes stay on each device. Managed
connections imported from Git start with password prompting. Linked aliases use the
receiving machine's default OpenSSH config. Bastion routes and profiles linked to an
alternate OpenSSH config are excluded. Connections that inherit SSH routing or authentication
stay local. Deleting a profile locally leaves its Git
record available to import again.

## Files and folder sync

Choose **Files** for side-by-side local and remote SFTP panes, or **Dock Files** to keep
the terminal beside them. Use the dock control to move Files below the terminal or expand
the Files view. Each file pane keeps its own path and back/forward history. Select rows
and use **Upload** or **Download**, or drag them to the other pane. These transfers use
the shared queue. Selecting a remote text file opens an editor tab. If the file changes
on the server before a save, use **Review server version** to read the latest copy.
**Keep my draft** updates the version that the next save will check. **Use server version**
loads the reviewed copy into the editor.

**Sync folder** compares file contents between the open local and remote directories.
Choose **Local to remote** or **Remote to local** and review the new, changed and
destination-only files. Sync keeps destination-only files and rechecks reviewed contents
before committing each transfer.
Folder sync skips unfinished Ternway transfers and paths blocked by a file or symlink.
Preview scans up to 1,000 entries per directory tree.

From **Hosts → FTPS**, enter an explicit TLS or implicit TLS endpoint. Ternway verifies
the server with system trust or a CA certificate file you supply. The FTPS browser uses
the system curl client and supports individual file uploads and downloads. Credentials
are kept in memory for the open browser. FTPS transfers run in that browser.

## Proxmox and Kubernetes inventory

Expand **Discover resources** on a managed SSH connection. **Discover Proxmox guests**
reads the cluster's VMs and LXC guests through `pvesh`. The SSH user needs permission
to list those resources. **Open console** opens a guest through its Proxmox HTTPS API.
Enter a token with `VM.Console` permission, and supply your cluster CA if the system
doesn't already trust it. To enter a guest address manually, use **Remote desktop**
in Hosts and choose **Proxmox console**. **Discover Kubernetes** uses `kubectl` and the kubeconfig
available to that SSH user. Choose a context and namespace to list pods. If access to
the namespace list is restricted, type a namespace and press Tab to load it.

## Services and remote desktops

Choose **Service and desktop shortcuts** on a saved SSH connection. Save an HTTP,
HTTPS, RDP or VNC endpoint as seen from that host. For a service listening on the SSH
host itself, use `127.0.0.1` and its remote port. **Open** binds a temporary loopback
port and forwards it over the SSH connection. **Stop tunnel** closes it. Disconnecting
the host or quitting Ternway also closes its service tunnels.

Saved RDP and VNC shortcuts open in Ternway. **Remote desktop** in Hosts also supports
direct TLS or a saved SSH route. RDP also supports an HTTPS RD Gateway. Verify the
desktop's TLS fingerprint before connecting. A shared, authenticated terminal is
required for routes through linked OpenSSH connections. The RDP form lets you request
up to four displays and enable remote audio. Use the viewer's clipboard buttons to
send local text or copy text from the remote desktop.
Use **Actual size** to scroll a large desktop at native resolution. Press
**Control+Alt+Shift+Escape** in the remote canvas to return keyboard focus to the viewer controls.

## Desktop launch shortcuts

Use **Create desktop shortcut** from a connection's menu to open its terminal from
Finder or your Linux desktop. The Files toolbar can save a shortcut to its current
directory. Saved workspaces and individual service shortcuts offer the same action.
Ternway saves a `.command` file on macOS and a `.desktop` launcher on Linux.
On Linux, approve launching the file if your desktop asks you to trust it. On macOS,
Finder opens the launcher through Terminal. Switch to the shortcut’s connection library
before opening it.

## Keybindings

Ghostty's defaults on Linux and iTerm2's on macOS. Every other key goes to the shell.

| Action | Linux | macOS |
|---|---|---|
| Copy / paste | Ctrl+Shift+C / Ctrl+Shift+V | Cmd+C / Cmd+V |
| New tab | Ctrl+Shift+T | Cmd+T |
| Close pane | Ctrl+Shift+W | Cmd+W |
| Split right / down | Ctrl+Shift+O / Ctrl+Shift+E | Cmd+D / Cmd+Shift+D |
| Move between panes | Ctrl+Alt+Arrows | Cmd+Option+Arrows |
| Zoom pane | Ctrl+Shift+Enter | Cmd+Shift+Enter |
| Next / previous tab | Ctrl+Tab / Ctrl+Shift+Tab, Ctrl+PgDn / Ctrl+PgUp | Cmd+Shift+] / Cmd+Shift+[ |
| Go to tab 1–8, last | Alt+1…8, Alt+9 | Cmd+1…8, Cmd+9 |
| Font size | Ctrl+= / Ctrl+- / Ctrl+0 | Cmd+= / Cmd+- / Cmd+0 |
| Select all | Ctrl+Shift+A | Cmd+A |
| Clear | | Cmd+K |
| Find in scrollback | Ctrl+Shift+F | Cmd+F |
| Command palette | Ctrl+Shift+P | Cmd+Shift+P, Cmd+Shift+O |
| Reload config | Ctrl+Shift+, | Cmd+Shift+, |
| Previous / next prompt | Ctrl+Shift+PgUp / Ctrl+Shift+PgDn | Cmd+Shift+↑ / Cmd+Shift+↓ |
| Copy last command's output | (palette) | Cmd+Shift+A |
| Broadcast input to all panes of the tab | Ctrl+Shift+Alt+I | Cmd+Option+I |
| Paste history | Ctrl+Shift+H | Cmd+Shift+H |
| Complete word from the pane's output | Ctrl+Shift+; | Cmd+; |

Pasting text with line breaks asks first unless the program enabled bracketed paste.

Ctrl+click (Cmd+click on macOS) opens URLs, and file paths printed in local panes, such as
`src/main.rs:12:5` from a compiler, in your editor at that line: terminal editors in a split, GUI
editors (VS Code, Zed, …) in their own window. Only paths that exist become links.

Dropping files on a local pane types their quoted paths; dropping them on an SSH pane uploads them
to that pane's directory (or the home directory) after asking. In a server's Network view, the
button on a listening TCP port forwards it to `localhost` in one click. Saved commands appear in the
command palette and are typed into the focused pane for you to run.
Bindings can be changed with `keybind =` lines in the config.

Use **Reconnect** in the remote terminal bar to open a fresh session in the focused pane,
including when the current connection is still running. The tab and split layout stay in place;
previous commands are not replayed. The button is disabled while a session is opening.

## Service shortcuts

Open a connection's **Service shortcuts** menu to save a web service such as Grafana or a local
development dashboard. Enter the host and TCP port as seen by the SSH server, then choose HTTP or
HTTPS and a browser path such as `/dashboard`. You can also save a shortcut from a listening
TCP port in **Network** or a published TCP port in **Containers**.

**Open** starts or reuses a loopback SSH tunnel and opens the service in your browser. The
shortcut list shows whether its tunnel is running and lets you stop it or edit the shortcut. Each
saved connection keeps its own shortcuts, and library backups include them.
For OpenSSH profiles, authenticate in the shared terminal before opening a service. HTTPS uses
the browser's normal certificate checks for the loopback address.

## Terminals beside server views

In a server's Files, Logs, Containers or any other view, `Ctrl+\`` (or **Dock terminal** in the
host navigation) docks that server's terminals beside the view, on the right or at the bottom, with
their tabs and splits. Drag the divider to resize. Views keep one set of state per server, so one
view at a time shares the screen with the terminals.

## Quick terminal

A drop-down terminal (Ghostty's quick terminal, iTerm2's hotkey window) with local shells. Give it
a global hotkey in the config, as in Ghostty:

```
keybind = global:super+grave_accent=toggle_quick_terminal
quick-terminal-position = top
quick-terminal-size = 40%
quick-terminal-autohide = true
```

Positions include top, bottom, left, right, and center. Size also accepts values such as
`40%,1200px` or `600px`. Autohide hides the terminal when it loses focus.

GNOME on Wayland does not let apps grab global keys (and ignores window positions). There, add a
custom shortcut in Settings → Keyboard that runs `ternway --toggle-quick`; that also works on
every other desktop. Closing the main window quits Ternway, quick terminal included.

## Triggers and inline images

Triggers (from iTerm2) act on output lines that match a regular expression:

```
trigger = highlight:#ff5555 /error|failed/i     # color the match
trigger = notify:Build finished /^Finished/     # desktop notification
trigger = mark /WARN/                           # mark in the scrollbar
```

Inline images work with sixel and iTerm2's protocol (`imgcat`); `image-storage-limit` (bytes, as in
Ghostty, `0` turns them off) caps their memory. Ghostty's kitty graphics protocol is not supported.

## Shell integration

Local zsh, bash and fish shells get integration automatically: zsh through a temporary `ZDOTDIR`
that then restores yours, bash through an rcfile that does what a login shell does (`/etc/profile`
and your first profile file) and then loads the integration, fish through `XDG_DATA_DIRS`. It marks
prompts and commands (OSC 133) and reports the working directory (OSC 7), which gives:

- a green or red mark next to each prompt for the command's exit status, also in the scrollbar
- jumping between prompts and copying the last command's output
- new tabs and splits that open in the focused pane's directory (`working-directory = inherit`)
- tab names that follow the running command or directory
- a desktop notification when a long command finishes, with `notify-on-command-finish = unfocused`
  (or `always`) and `notify-on-command-finish-after = 10s`

SSH sessions get the same with `remote-shell-integration = true`. Ternway then installs the
scripts on each server once per version, in `~/.cache/ternway/shell-integration/` (over SFTP),
and starts your login shell through them; SSH splits and tabs open in the remote directory. Without
SFTP the shell starts as usual.

Set `shell-integration = none` to turn it off. Shells already integrated for Ghostty, iTerm2 or
VS Code emit the same sequences and work too.

## Navigating remote files

In **Files**, use the back and forward buttons to revisit directories in the current workspace.
**Directories → Go to path** opens an absolute remote path. Bookmark a directory to revisit it
from any workspace for the same host. Bookmarks persist across restarts and are included in
library backups. Use the same menu to rename or remove them.

**Directories → Open in VS Code Remote** opens the current directory using VS Code's Remote - SSH
extension and its own SSH authentication. Install the extension and the local `code` command.
Use an OpenSSH alias from the default SSH config for a custom port or jump host.

## Server monitor

Open **Server monitor** from the rail or from a selected host’s actions on **Hosts**.
Star the hosts you want to watch, then choose **Refresh watched**. To check a single
host, select its name and choose **Check now**. **Auto-check** runs a check of watched
hosts every minute while that Ternway window is open.

The table shows CPU, RAM, swap, root disk usage, load, and the last 24 checks in the
current window. Select a host for uptime, temperature, and filesystem details when
the host provides those readings. Use **Thresholds** to set the CPU, RAM, swap, and
root disk percentages that mark a reading as warning or critical. The watch list and
thresholds are saved per connection library on this device. If a check needs SSH
authentication or host-key review, open the host’s terminal to complete it.

## Snippets and reusable scripts

Open **Snippets** from the rail to search, create, and edit your saved shell commands,
including commands you previously saved in **Commands**. Assign a snippet to one host
or make it available to all hosts. To run it, review the command, choose a host, and
select **Run on host**. The output and exit status appear on the Snippets page.
For a single-line command without parameters, choose **Insert in terminal** to put it
at the prompt for review. Saved commands are also available from the terminal’s
command palette.

Add optional parameter labels, one per line. A script runs in `sh` and receives the
values as positional arguments `$1`, `$2`, and so on.

Enable **Accept remote paths from Files** to use the script in the remote file browser.
Choose **Run script** in **Files**, select up to 64 visible files or folders, and run it
on the shown connection. **Run script** in an item’s menu preselects that path. The
selected paths follow any parameter values in the argument list. For a script with
no parameter labels, `printf '%s\n' "$@"` prints each selected path. Files and Commands
show the output and exit status after the run. Ternway does not save the supplied
values or path selections.

## Editing remote files locally

In a server's Files view, the terminal button on a file opens it in your editor in a local pane
(`$VISUAL`/`$EDITOR` from your login shell, or `editor = …` in the config, e.g. `editor = code --wait`).
Every save is uploaded with the same atomic write as the built-in editor. If the file changed on
the server since you opened it, Ternway asks before overwriting. The local copy lives in a
private temporary directory and is removed when the editor exits.

## Updates

Settings → **Updates**, or "Check for updates" in the command palette, asks GitHub for the latest
release. Ternway never checks on its own. When a newer version exists it shows the release
notes; **Download and install** downloads it, verifies its signature and installs it. The progress
steps distinguish installation from the restart needed to run the new version. Once installation
finishes, choose **Restart to finish update**, or keep working and restart later. A reminder
stays in your workspace and other open windows even after closing Settings. Restarting ends
the programs running in your terminals, so Ternway asks before restarting.

AppImage, `.deb`, `.rpm` and macOS installs update in place; for `.deb` and `.rpm` your system asks
for your password. Builds from source show a link to the releases page instead.

## Session restore

Saved terminal tabs come back dormant after a restart: layout, each pane's directory (with shell integration) and
profile, and up to 1,000 lines of scrollback per pane. Running programs are not resumed, and no commands are replayed. Local remains closed when
you saved the layout that way. Set `window-save-state = never` to turn it off.

## Configuration

Terminal settings live in `~/.config/ternway/config`, in
[Ghostty's config format](https://ghostty.org/docs/config). The file is created on first run and
includes your Ghostty config with `config-file = ?~/.config/ghostty/config`. Lines after the
include override shared settings for Ternway. Changes apply when
the file is saved. Settings shows the file, any errors, and the Ghostty keys Ternway ignores.

Supported so far: `font-family`, `font-size`, `theme` (including `light:…,dark:…`, resolved from
Ghostty's theme directories), `background`, `foreground`, `palette`, `cursor-color`, `cursor-text`,
`selection-background`, `selection-foreground`, `cursor-style`, `cursor-style-blink`,
`copy-on-select`, `clipboard-paste-protection`, `clipboard-paste-bracketed-safe`,
`clipboard-trim-trailing-spaces`, `scrollback-limit`, `wait-after-command`, `keybind`,
`config-file`, `command`, `working-directory`, `env`, `shell-integration`,
`notify-on-command-finish`, `notify-on-command-finish-after`, `window-save-state`,
`image-storage-limit`, `quick-terminal-position`, `quick-terminal-size`, `quick-terminal-autohide`
and `keybind = global:…`, plus Ternway's own `editor`, `trigger` and (in profiles) `match-host`.

Additional terminal and window settings: `title`, `fullscreen`, `adjust-underline-position`
(in pixels), `clipboard-read`, `clipboard-write`, `click-repeat-interval` (milliseconds),
`window-height` (rows), `window-width` (columns), `window-theme`, `window-decoration`,
`window-inherit-font-size`, and `resize-overlay`. Set workspace dimensions, fullscreen, and
native window decorations in Ternway's config or a Ternway-specific include. Ternway uses its
normal workspace geometry and frame with the shared Ghostty config. Configured rows and columns
account for interface zoom and workspace controls, within display limits. Saving unrelated
settings preserves a window you resized manually.

`clipboard-read` and `clipboard-write` control programs' OSC 52 clipboard requests, with
`deny` (the default), `allow`, or `ask`. They do not disable your own Copy and Paste actions. `copy-on-select = true` and
`copy-on-select = clipboard` both copy to the system clipboard in Ternway.
Clipboard requests in restored scrollback never run. `click-repeat-interval = 0` disables
repeated-click selection; otherwise double-click selects a word and triple-click selects a row.

`auto-update` accepts `off` (the default), `check`, or `download`. Enabled checks run on startup
and every six hours in the main workspace; automatic downloads are signature-verified and wait
for you to choose Install. Restart is always your choice. `auto-update-channel = stable` selects
Ternway's published release channel; other channels report a configuration error.

**Profiles** are files in `~/.config/ternway/profiles/`, in the same format, layered on top of the
main config. Open one with "New tab: <name>" in the command palette. A profile with
`match-host = prod-*` is used for SSH tabs to servers whose host or name matches, for example to
give production a different background:

```
# ~/.config/ternway/profiles/prod
match-host = prod-*
background = 3a1418
```

## Safety and privacy

Ternway runs on your computer and uses encrypted connections to your servers. Saved secrets are encrypted locally.
Disruptive operations such as firewall changes, account deletion or service actions ask for
confirmation first; keep an independent recovery path before changing remote access or critical services.

## About Ternway

Open Settings → About Ternway to view the version, platform, credits and license,
or copy build details when reporting an issue. Copied details contain only the
version, OS/architecture, build type and source commit.

## SSH agents

Open **Keys** from the sidebar to see local key files, SSH-agent identities and linked
user certificates. **Generate key** opens `ssh-keygen` in a terminal for Ed25519, ECDSA,
RSA and FIDO2 keys. Use the OpenSSH connection’s **Keys, certificates and agent forwarding**
settings to choose an identity file, user certificate or per-host forwarding preference.
The installed OpenSSH client and the security key provider handle FIDO2 signing.

Managed connections can use Ed448 PKCS#8 private key files in PEM form to sign in to a
server that accepts `ssh-ed448`. Choose **Private key** and enter its path. This feature
covers user authentication.

Use **Port forwarding** in the sidebar to see rules across the current library. Expand a
rule’s **OpenSSH command** to copy its forwarding arguments.

In Settings → SSH identities, the default endpoint is `env:SSH_AUTH_SOCK`.
Ternway resolves it from the application's environment each time it connects.
Use an absolute socket path (or `~/…`) when selecting a different agent or when
a desktop launch does not inherit SSH_AUTH_SOCK. The UI explains when the
environment variable is unavailable.

All endpoints use the same standard SSH-agent client for key enumeration and
authentication signing. OpenSSH and compatible password-manager agents share
this path. The agent controls access to its keys and any signing approval.
The optional 1Password shortcut only finds a socket; it does not select a
different signing implementation.

For an explicitly authorized live check against your own test host, run:

```sh
TERNWAY_TEST_SSH_HOST=your-test-host TERNWAY_TEST_SSH_USER=your-test-user TERNWAY_TEST_SSH_AGENT_SOCKET=/absolute/path/to/agent.sock cargo test --manifest-path src-tauri/Cargo.toml --lib live_agent_login_and_read_only_command -- --ignored
```

TERNWAY_TEST_SSH_PORT is optional (default 22). If the agent socket override is
omitted, the test uses SSH_AUTH_SOCK. The check enforces known_hosts, runs a fixed
read-only printf command, disconnects and removes its temporary profile store.
A separate opt-in 1Password regression remains available. Protocol support does
not guarantee support for every provider policy, key type or agent extension.

On macOS, open Settings from the Ternway menu or press ⌘,. Settings uses separate
Appearance, Terminal, Connections, Security, Updates and About pages.
Choose a page in the navigation; only that page is shown. Arrow keys, Home and End also switch
pages when the navigation has focus. The page scrolls independently while navigation and Done stay visible.

Use **Settings → Appearance → Interface → Interface font** to change text throughout the app. **System default**
follows your desktop's UI font. Use **Browse installed fonts** to search and select a family
installed on this device. Configure shell text separately under **Settings → Terminal → Text**.

**Interface text size** resizes app text from 90% to 130%. **Interface scale** zooms the whole
window. **Interface density** adjusts spacing in the connection library, Files, Settings and
toolbars. **Interface motion** follows the system by default and offers Reduce motion and
Full motion overrides.

In **Settings → Appearance → Themes**, preview any of the 30 built-in themes or create one
custom palette in each of the Light and Dark galleries. A custom palette can change workspace
and terminal colors. Save it, then select its swatch to use it.

Set **Theme mode** to **Follow system** to choose separate light and dark palettes and switch
with your system appearance. The light/dark shortcut makes a manual choice and remembers your
last manual theme in each mode. Explicit terminal config and profile colors keep priority.
See [theme details](docs/THEMES.md).

Use **Edit connection → Connection appearance** to add a label such as Production or an accent
color. Both appear in the connection library and on workspace tabs. You can search the library
by label. Duplicating a connection and exporting a library backup preserve its appearance.

## Sidebar layout

Use **Collapse connections** at the bottom of the library to give the workspace more room.
The compact rail keeps connection search, new connections, and saved workspaces available.
A narrow window uses the compact rail automatically. Expand it to see the library over
the workspace. Escape dismisses it. Your desktop width and collapse preference are
restored when the window widens.

Drag the library’s right edge to resize it. With the edge focused, use Left/Right arrows
(10 pixels), Shift+Left/Right (40 pixels), Home (minimum) or End (available maximum).
Release the pointer or key to save. Escape cancels an unfinished resize. Double-click
the edge or use **Reset width** to restore the 238-pixel default.

The main config accepts widths from 160 to 600 pixels and the same preferences appear in
**Settings → Terminal → Workspace**.

```ini
sidebar-width = 238
sidebar-collapsed = false
```

## Editing terminal settings

Settings → Terminal provides controls for terminal and workspace settings, including fonts,
colors and palettes, clipboard behavior, shortcuts, environment variables, output triggers,
window behavior, notifications, quick terminal and updates. Expand a group, edit values and
choose **Save settings**. **Use inherited / default value** removes a local override when you
save; included files then supply the value. Shell options apply to new sessions. Window
preferences apply when saved; changing dimensions also resizes the current window. Clipboard history and saved scrollback remain opt-in.

The same settings are readable and editable in `~/.config/ternway/config`. GUI saves preserve
comments, unknown options and included Ghostty files. If an external editor changes the file
while your form is open, saving asks you to reload instead of overwriting the external changes.
Workspace appearance and zoom are stored as `app-theme` and `interface-scale` too.

Use the configuration selector to edit a profile, or **New profile** and **Delete profile** to
manage files in the adjacent `profiles/` directory. Profiles inherit the main configuration;
`match-host` applies a profile automatically to matching SSH hostnames or connection names.
**Included config files** edits `config-file` entries: one path per line, with an optional `?`
prefix for files that need not exist. GUI overrides apply after those includes.
