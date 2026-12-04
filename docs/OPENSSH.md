# OpenSSH connections

Choose **OpenSSH config** in the connection editor, or **Keep linked to OpenSSH config**
when importing. Ternway saves the alias and configuration reference, then launches the
installed `/usr/bin/ssh` in an interactive terminal. It does not flatten the configuration
or run SSH while discovering or saving connections.

In **Import SSH config**, browse for a file or enter its path and choose **Read configuration**.
Choose **Whole configuration** to import every eligible explicit alias, or **Choose hosts** to
pick individual aliases. Search by alias, address or username; **Select visible** and **Clear
visible** affect only search results and keep choices outside the search. Changing connection
mode preserves your choices. Whole configuration includes Git services; managed mode skips
aliases whose advanced rules require OpenSSH. Wildcard rules stay in the linked source file.

The preview marks previously imported aliases and reports missing ones without deleting them.
Repeated imports reuse existing connections; enable the update option to refresh routing and
authentication while keeping your names, folders, tags and notes. Changing the source path
requires a fresh preview. Imports show progress; **Stop** finishes the current host and leaves
the rest ready to import. If a save fails, earlier saves remain, and retry skips those completed
in the current dialog. Closing the dialog also stops after the current host.

OpenSSH evaluates its configuration at connection time. This covers ProxyJump chains,
ProxyCommand, dynamic Match rules, canonicalization, IdentityAgent, multiple IdentityFile
and CertificateFile entries, hardware keys, authentication preferences, host-key policies,
forwarding and multiplexing, subject to the installed client's capabilities.
See the [OpenSSH client manual](https://man.openbsd.org/ssh) and
[configuration reference](https://man.openbsd.org/ssh_config).

Under **Keys, certificates and agent forwarding** in the connection editor, you can
choose an identity file, add a user certificate or override agent forwarding for this
profile. Blank fields use the original OpenSSH configuration. After changing an override,
reconnect to open a new authenticated transport.

| Behavior | OpenSSH config connection | Managed connection |
| --- | --- | --- |
| Configuration | Live alias/file reference | Copies supported settings |
| User and system defaults | Normal OpenSSH defaults; custom files use `-F` | Imported supported fields |
| Authentication and MFA | Prompts in the terminal; configured agents/providers | Ternway password vault, key or agent |
| ProxyJump, ProxyCommand, dynamic rules | OpenSSH evaluates them when connecting | Unsupported import settings require manual setup |
| Graphical tools | Files and tunnels share the authenticated connection | Additional server tools according to host capabilities |
| Remote shell integration and split cwd | Determined by the original config | Ternway integration when enabled |

Leave the config file blank for normal user and system configuration. Linking the usual
`~/.ssh/config` also retains system defaults. Other files are passed with `-F`, which
excludes system defaults. Use `none` to explicitly ignore configuration files.

Aliases requiring advanced settings are available for explicit selection during linked
import. Git service aliases remain unchecked. Wildcard-only or connection-dependent Include
files may not provide a discoverable alias; add a connection by alias or hostname manually.
Discovery expands local Include tokens `%d`, `%u` and `%%` without executing commands.

Configured commands and forwarding take effect when a terminal opens. By default, Ternway
uses a private, app-owned ControlMaster socket: terminals, SFTP and local/remote/SOCKS
forwarding reuse that authenticated transport. File operations never silently initiate a
second login or re-evaluate config hooks. Authenticate in the terminal first.

Sharing overrides ControlMaster, ControlPath, ControlPersist and ForkAfterAuthentication,
and uses ServerAliveInterval=15 / ServerAliveCountMax=3 to detect broken transports.
Choose **Use configured multiplexing** in the connection editor for the original terminal-only
behavior. External masters are never terminated. Closing a terminal leaves an owned master
available for up to five idle minutes; Disconnect and application exit close owned masters.
Config edits apply after disconnect/reconnect. A crashed app's idle masters expire automatically.

The SFTP adapter uses bounded SFTP v3 binary packets over the OpenSSH subsystem channel;
SSH encryption, authentication and host trust remain with the system client. Paths containing
spaces, newlines and Unicode are supported. Atomic overwrites require the server's
posix-rename extension.

Compatibility follows the installed OpenSSH version. The macOS client tested here fails
with ProxyJump when a custom config filename contains spaces, including when invoked outside
Ternway. Use a filename without spaces for that combination. Direct connections with spaced
config filenames are tested.

## Verification

macOS and Linux CI run a disposable SSH fixture with generated keys and isolated known_hosts.
It exercises ProxyJump, ProxyCommand, multiple keys, IdentityAgent none, Match exec at connect
time, RemoteCommand, strict host-key checking, password input without echo, live config edits,
PTY resize and closing the correct remote session. Discovery and save tests verify that config
commands do not execute. Hardware devices, real password managers and external network policies
still need separate live checks.

## Session recovery

Session labels distinguish opening, authentication, authenticated readiness and disconnects.
Focus, visibility and network changes trigger health checks of existing sessions. They never
start a login or replay terminal input. Shared OpenSSH detects an unresponsive transport
with encrypted keepalives; managed sessions also send keepalives. OS/browser network hints
alone do not prove a server is unreachable.

Disconnected remote panes retain their output. **Reconnect** opens a fresh session and does
not repeat a pane command (including container/editor commands). OpenSSH's configured login
hooks and RemoteCommand still run when you explicitly reconnect. Terminal processes do not
survive disconnect, application exit or restart; use tmux or another server-side multiplexer
when process survival is required.
