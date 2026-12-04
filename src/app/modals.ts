import { libraryProfilesContent } from "./library-profiles";
import { gitLibraryContent } from "./git-library";
import { renderShortcutDialogBody } from "./service-shortcuts-view";
import { renderSshImportForm } from "./ssh-import";
import { renderScriptRunForm } from "./saved-scripts";
import { renderTailscaleImportForm } from "./tailscale-import";
import { renderConfigEditor } from "./config-editor";
import { renderSettingsPages, type SettingsPageContent } from "./settings-pages";

import { renderAppearance } from "./appearance-view";
import { hostDetailsRestriction } from "./host-details";
import { renderRemoteHostContent } from "./host-details-view";
import { libraryToolsContent } from "./library-tools";
import { workspaceLibraryContent } from "./workspace-library";
import { renderAboutContent } from "./about";
import { icon } from "../icons";
import { folderSyncReview } from "./file-panes";
import { tmuxSessionList } from "./session-tools";
import { renderFtps } from "./ftps";
import { renderDesktopScreen } from "./desktop-screen";
import type { ServerProfile } from "../types";
import { escapeHtml } from "./format";
import { render } from "./render";
import { enhanceSelects } from "./select-controls";
import { renderUpdateSection } from "./updater";
import { platform, root, state } from "./state";
import { focusModal } from "./modal-state";
import { effectiveFolderDefaults, folderDefaultsContent, renderFolderInheritance, syncFolderInheritance } from "./folder-defaults";
import { CONNECTION_ACCENTS } from "./connection-appearance";

export function renderAppDialog(): string {
  const prompt = state.appDialogPrompt;
  if (!prompt) return "";
  const iconName = prompt.kind === "warning" ? "shield" : "info";
  return `<div class="backdrop app-dialog-backdrop" data-app-dialog><div class="modal modal-small app-dialog" role="alertdialog" aria-modal="true" aria-labelledby="app-dialog-title" aria-describedby="app-dialog-message"><div class="modal-head"><h2 id="app-dialog-title">${escapeHtml(prompt.title)}</h2><button class="close-button" data-action="cancel-app-dialog" aria-label="Close dialog">${icon("close")}</button></div><div class="modal-body form-stack"><div class="app-dialog-message ${prompt.kind}">${icon(iconName)}<p id="app-dialog-message">${escapeHtml(prompt.message)}</p></div><div class="modal-actions"><span></span><div class="modal-actions-right">${prompt.cancelLabel ? `<button class="button button-quiet" data-action="cancel-app-dialog">${escapeHtml(prompt.cancelLabel)}</button>` : ""}<button class="button ${prompt.kind === "warning" ? "button-danger" : "button-primary"}" data-action="accept-app-dialog">${escapeHtml(prompt.confirmLabel)}</button></div></div></div></div></div>`;
}

export function confirm(messageText: string, options: { title?: string; kind?: string; confirmLabel?: string } = {}): Promise<boolean> {
  if (state.finishAppDialogWaiter) return Promise.resolve(false);
  state.appDialogPrompt = { title: options.title ?? "Confirm action", message: messageText, kind: options.kind === "warning" ? "warning" : "info", confirmLabel: options.confirmLabel ?? "Continue", cancelLabel: "Cancel" };
  const waiter = new Promise<boolean>((resolve) => { state.finishAppDialogWaiter = resolve; });
  root.insertAdjacentHTML("beforeend", renderAppDialog());
  window.setTimeout(() => root.querySelector<HTMLButtonElement>('[data-action="accept-app-dialog"]')?.focus(), 0);
  return waiter;
}

export async function message(messageText: string, options: { title?: string } = {}): Promise<void> {
  if (state.finishAppDialogWaiter) return;
  state.appDialogPrompt = { title: options.title ?? "Ternway", message: messageText, kind: "info", confirmLabel: "Close" };
  const waiter = new Promise<boolean>((resolve) => { state.finishAppDialogWaiter = resolve; });
  root.insertAdjacentHTML("beforeend", renderAppDialog());
  window.setTimeout(() => root.querySelector<HTMLButtonElement>('[data-action="accept-app-dialog"]')?.focus(), 0);
  await waiter;
}

export function finishAppDialog(value: boolean): void {
  const finish = state.finishAppDialogWaiter;
  state.finishAppDialogWaiter = null;
  state.appDialogPrompt = null;
  root.querySelector<HTMLElement>("[data-app-dialog]")?.remove();
  finish?.(value);
}

export function renderModal(): string {
  if (state.modal === "folder-defaults") return renderModalShell("Folder defaults", escapeHtml(state.defaultsFolderPath || state.snapshot.defaultConnectionFolder || "Default"), folderDefaultsContent(), "modal-small");
  if (state.modal === "library-profiles") return renderModalShell("Connection libraries", "", libraryProfilesContent(), "modal-library-profiles");
  if (state.modal === "git-library") return renderModalShell("Git library sync", "", gitLibraryContent(), "modal-git-library");
  if (state.modal === "library-tools") return renderModalShell("Connection library", "Organize, back up and recover your connections.", libraryToolsContent(), "modal-settings modal-library");
  if (state.modal === "workspaces") return renderModalShell("Workspaces", "Saved connections and terminal layouts for each project.", workspaceLibraryContent(), "modal-workspaces");
  if (state.modal === "server") return renderServerModal();
  if (state.modal === "host-details") return renderHostDetailsModal();
  if (state.modal === "workspace-tab-rename") return renderWorkspaceTabRenameModal();
  if (state.modal === "service") return renderServiceModal();
  if (state.modal === "folder") return renderFolderModal();
  if (state.modal === "folder-sync") return renderModalShell("Sync folders", "", folderSyncReview(), "modal-service");
  if (state.modal === "tmux") return renderModalShell("tmux sessions", "Closing a tmux pane detaches its client and leaves the remote session running.", tmuxSessionList(), "modal-service");
  if (state.modal === "ftps") return renderModalShell("FTPS", "", renderFtps(), "modal-service");
  if (state.modal === "desktop-screen") return renderModalShell("Remote desktop", "", renderDesktopScreen(), "modal-desktop-screen");
  if (state.modal === "docker") return renderDockerModal();
  if (state.modal === "input-prompt") return renderTextInputModal();
  if (state.modal === "compose-scale") return renderComposeScaleModal();
  if (state.modal === "ssh-import") return renderSshImportModal();
  if (state.modal === "tailscale-import") return renderModalShell(
    "Import Tailscale devices",
    "Choose devices from the active tailnet. Imported connections use your local OpenSSH configuration.",
    renderTailscaleImportForm(state.snapshot.defaultConnectionFolder ?? "Default", state.snapshot.connectionFolders ?? []),
    "modal-ssh-import modal-tailscale-import",
  );
  if (state.modal === "identities") return renderIdentitiesModal();
  if (state.modal === "about") return renderModalShell("About Ternway", "A desktop workspace for local and remote development.", renderAboutContent(), "modal-about", tipButton(true));
  if (state.modal === "updates") return renderModalShell("Software update", "Get the latest Ternway release from GitHub.", `<div class="modal-body">${renderUpdateSection(true)}<div class="modal-actions"><button class="button button-quiet" data-action="close-modal">Close</button></div></div>`, "modal-updates");
  if (state.modal === "security") return renderSecurityModal();
  if (state.modal === "ssh-password") return renderSshPasswordModal();
  if (state.modal === "master-password") return renderMasterPasswordModal();
  if (state.modal === "host-key") return renderHostKeyModal();
  if (state.modal === "change-password") return renderChangePasswordModal();
  if (state.modal === "reset-credentials") return renderResetCredentialsModal();
  if (state.modal === "cron") return renderCronModal();
  if (state.modal === "user") return renderUserModal();
  if (state.modal === "user-password") return renderUserPasswordModal();
  if (state.modal === "package-details") return renderPackageDetailsModal();
  if (state.modal === "command") return renderCommandModal();
  if (state.modal === "script-run" && state.scriptRun) {
    const run = state.scriptRun;
    const title = run.scripts.length === 1 ? `Run ${escapeHtml(run.scripts[0].name)}` : "Run a saved script";
    return renderModalShell(title, `Runs on ${escapeHtml(run.target)}`, renderScriptRunForm(run));
  }
  if (state.modal === "tunnel") return renderTunnelModal();
  if (state.modal === "service-shortcuts") {
    const dialog = state.shortcutDialog;
    if (!dialog) return "";
    const server = state.snapshot.servers.find(item => item.id === dialog.serverId);
    return renderModalShell("Service and desktop shortcuts", escapeHtml(server?.name),
      renderShortcutDialogBody(dialog), "modal-service-shortcuts");
  }
  return renderInspectModal();
}

function renderHostDetailsModal(): string {
  const dialog = state.hostDetails;
  const server = state.snapshot.servers.find(item => item.id === dialog?.serverId);
  if (!server || !dialog) return renderModalShell("Host details", "", '<div class="modal-body">This connection is no longer available.</div>', "modal-host-details");
  const restriction = hostDetailsRestriction(server);
  const disabled = restriction || dialog.busy || state.activeOperation ? " disabled" : "";
  return renderModalShell("Host details", escapeHtml(server.name), `<div class="modal-body host-detail-body">
    ${renderRemoteHostContent(server)}
    ${dialog.error ? `<p class="inline-error" role="alert">${escapeHtml(dialog.error)}</p>` : ""}
    <div class="host-detail-controls">
      <button type="button" class="button button-quiet" data-action="refresh-host-details"${disabled}>${icon("refresh")} ${dialog.busy === "details" ? "Refreshing…" : "Refresh details"}</button>
      <button type="button" class="button button-quiet" data-action="check-host-public-ip" aria-describedby="host-public-ip-help"${disabled}>${icon("network")} ${dialog.busy === "publicIp" ? "Checking…" : "Check public IP"}</button>
    </div>
    <p class="host-observation" id="host-public-ip-help">${restriction ?? "The public IP check contacts ipify from the remote host. It can reflect a gateway or VPN exit."}</p>
  </div>`, "modal-host-details");
}

function tipButton(inAbout: boolean): string {
  return `<button type="button" class="button button-quiet modal-tip" data-action="open-project-link" data-project-link="support" data-in-about="${inAbout}"><span aria-hidden="true">♥</span> Leave a tip on Ko-fi</button>`;
}

export function renderModalShell(title: string, subtitle: string, body: string, size = "", headerAction = ""): string {
  const close = `<button class="close-button" data-action="close-modal" aria-label="Close dialog"${size === "modal-about" ? " autofocus" : ""}>${icon("close")}</button>`;
  return `<div class="backdrop" data-backdrop><div class="modal ${size}" role="dialog" aria-modal="true" aria-labelledby="modal-title"${subtitle ? ' aria-describedby="modal-subtitle"' : ""}><div class="modal-head">${size === "modal-server" ? `<span class="workspace-host-icon">${icon("server")}</span>` : ""}<div><h2 id="modal-title">${title}</h2>${subtitle ? `<p id="modal-subtitle">${subtitle}</p>` : ""}</div>${headerAction ? `<div class="modal-header-actions">${headerAction}${close}</div>` : close}</div>${body}</div></div>`;
}

export function renderTextInputModal(): string {
  const prompt = state.textInputPrompt;
  if (!prompt) return "";
  const required = prompt.allowEmpty ? "" : "required";
  const control = prompt.choices
    ? `<select name="value" ${required} autofocus>${prompt.allowEmpty ? `<option value="">All services</option>` : ""}${prompt.choices.map((choice) => `<option value="${escapeHtml(choice)}" ${choice === prompt.defaultValue ? "selected" : ""}>${escapeHtml(choice)}</option>`).join("")}</select>`
    : prompt.multiline
      ? `<textarea name="value" rows="5" ${required} autofocus placeholder="${escapeHtml(prompt.placeholder ?? "")}">${escapeHtml(prompt.defaultValue)}</textarea>`
      : `<input name="value" ${required} autofocus value="${escapeHtml(prompt.defaultValue)}" placeholder="${escapeHtml(prompt.placeholder ?? "")}"/>`;
  return renderModalShell(escapeHtml(prompt.title), "Enter the value below to continue.", `<form class="modal-body form-stack" data-form="input-prompt"><label class="field"><span>${escapeHtml(prompt.label)}</span>${control}</label><div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">Cancel</button><button type="submit" class="button button-primary">Continue</button></div></form>`, "modal-small");
}

let preservedTextPrompt: { previousFocus: HTMLElement | null } | null = null;
export function requestTextInput(prompt: NonNullable<typeof state.textInputPrompt>, preserveWorkspace = false): Promise<string | null> {
  if (state.finishTextInputWaiter) return Promise.resolve(null);
  preservedTextPrompt = preserveWorkspace && !state.modal ? { previousFocus: document.activeElement as HTMLElement | null } : null;
  state.textInputPrompt = prompt;
  state.modal = "input-prompt";
  const waiter = new Promise<string | null>((resolve) => { state.finishTextInputWaiter = resolve; });
  if (preservedTextPrompt) {
    root.insertAdjacentHTML("beforeend", renderTextInputModal());
    enhanceSelects(root);
    focusModal(root);
  } else render();
  return waiter;
}

export function finishTextInput(value: string | null): void {
  const finish = state.finishTextInputWaiter;
  const preserved = preservedTextPrompt;
  preservedTextPrompt = null;
  state.finishTextInputWaiter = null;
  state.textInputPrompt = null;
  state.modal = null;
  if (preserved) {
    root.querySelector('form[data-form="input-prompt"]')?.closest("[data-backdrop]")?.remove();
    if (preserved.previousFocus?.isConnected) preserved.previousFocus.focus({ preventScroll: true });
  } else render();
  finish?.(value);
}

export function renderWorkspaceTabRenameModal(): string {
  const tab = state.openServerTabs.find((item) => item.id === state.renamingWorkspaceTabId);
  const server = tab && state.snapshot.servers.find((item) => item.id === tab.serverId);
  if (!tab || !server) return "";
  return renderModalShell("Rename tab", "Give this workspace tab a short label. Leave it blank to use the server name.", `<form class="modal-body form-stack" data-form="workspace-tab-rename"><label class="field"><span>Tab name</span><input name="label" value="${escapeHtml(tab.label ?? server.name)}" maxlength="80" autofocus/></label><div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">Cancel</button><button type="submit" class="button button-primary">Save name</button></div></form>`, "modal-small");
}

export function renderHostKeyModal(): string {
  const prompt = state.hostKeyPrompt;
  if (!prompt) return "";
  if (prompt.unknown) {
    const unknown = prompt.unknown;
    return renderModalShell(
      "First connection to this server",
      `${escapeHtml(unknown.host)}:${unknown.port} is not yet saved in <code>~/.ssh/known_hosts</code>.`,
      `<div class="modal-body form-stack"><div class="credential-warning">${icon("shield")}<div><strong>Review the server's fingerprint before trusting it.</strong><p>Ternway never trusts a first-contact host key silently. Verify this fingerprint through a trusted channel before it is added to your known hosts.</p></div></div>${prompt.error ? `<div class="inline-error">${icon("info")}<span>${escapeHtml(prompt.error)}</span></div>` : ""}<div class="host-key-comparison"><div><span>Key type</span><code>${escapeHtml(unknown.keyType)}</code></div><div><span>Fingerprint</span><code>${escapeHtml(unknown.fingerprint)}</code></div></div><p class="security-footnote">Trusting adds this key to <code>~/.ssh/known_hosts</code>; future changes will be flagged.</p><div class="modal-actions"><button type="button" class="button button-quiet" data-action="reject-host-key">Cancel</button><button type="button" class="button button-danger" data-action="trust-host-key">Trust key &amp; connect</button></div></div>`,
      "modal-security",
    );
  }
  const mismatch = prompt.mismatch;
  if (!mismatch) return "";
  const oldKeys = mismatch.oldFingerprints.length
    ? mismatch.oldFingerprints.map((fingerprint) => `<code>${escapeHtml(fingerprint)}</code>`).join("")
    : `<code>Unavailable</code>`;
  return renderModalShell(
    "SSH host identity changed",
    `${escapeHtml(mismatch.host)}:${mismatch.port} presented a different ${escapeHtml(mismatch.keyType)} host key.`,
    `<div class="modal-body form-stack"><div class="credential-warning">${icon("shield")}<div><strong>Verify this change before continuing.</strong><p>A changed host key can be expected after a server rebuild, but it can also indicate that another machine is intercepting the connection.</p></div></div>${prompt.error ? `<div class="inline-error">${icon("info")}<span>${escapeHtml(prompt.error)}</span></div>` : ""}<div class="host-key-comparison"><div><span>Previously trusted</span>${oldKeys}</div><div><span>Presented now</span><code>${escapeHtml(mismatch.newFingerprint)}</code></div></div><p class="security-footnote">Confirm the new fingerprint through a trusted channel before replacing the saved entry in <code>~/.ssh/known_hosts</code>.</p><div class="modal-actions"><button type="button" class="button button-quiet" data-action="reject-host-key">Cancel</button><button type="button" class="button button-danger" data-action="trust-host-key">Trust new key & connect</button></div></div>`,
    "modal-security",
  );
}

export function renderCronModal(): string {
  const job = state.editingCron;
  return renderModalShell(job ? "Edit cron job" : "Add cron job", "Use a five-field schedule or @daily, @weekly or @reboot. Jobs use the server’s cron timezone.", `<form class="modal-body form-stack" data-form="cron"><label class="field"><span>Common schedule</span><select data-field="cron-preset"><option value="">Custom expression</option><option value="*/5 * * * *">Every 5 minutes</option><option value="0 * * * *">Every hour</option><option value="0 0 * * *">Daily at midnight</option><option value="0 0 * * 0">Weekly on Sunday</option><option value="0 0 1 * *">Monthly</option></select></label><label class="field"><span>Cron expression</span><input name="schedule" value="${escapeHtml(job?.schedule ?? "0 * * * *")}" required placeholder="0 * * * *"/><small class="field-hint">minute · hour · day of month · month · day of week</small></label><label class="field"><span>Command</span><textarea name="command" required rows="4" placeholder="/usr/local/bin/backup">${escapeHtml(job?.command ?? "")}</textarea></label><label class="favorite-check"><input type="checkbox" name="enabled" ${job?.enabled === false ? "" : "checked"}/><span></span>Enabled</label><div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">Cancel</button><button type="submit" class="button button-primary">Save cron job</button></div></form>`, "modal-small");
}

export function renderUserModal(): string {
  return renderModalShell("Create Linux user", "The password is sent through the protected SSH channel and is never saved by Ternway.", `<form class="modal-body form-stack" data-form="user"><div class="credential-warning">${icon("info")}<div><strong>Password changes are immediate.</strong><p>Share credentials through a secure channel and require the user to rotate them after first login.</p></div></div><label class="field"><span>Username</span><input name="name" required pattern="[A-Za-z0-9_.+-]+"/></label><div class="form-grid"><label class="field"><span>Home directory</span><input name="home" placeholder="created automatically"/></label><label class="field"><span>Login shell <small>optional</small></span><input name="shell" placeholder="use the server default"/></label></div><label class="field"><span>Supplementary groups <small>comma separated</small></span><input name="groups" placeholder="sudo,docker"/></label><label class="field"><span>Initial password <small>optional</small></span><input name="password" type="password" autocomplete="new-password"/></label><div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">Cancel</button><button type="submit" class="button button-primary">Create user</button></div></form>`, "modal-security");
}

export function renderUserPasswordModal(): string {
  return renderModalShell("Reset Linux password", `Set a new password for ${escapeHtml(state.passwordUser)}.`, `<form class="modal-body form-stack" data-form="user-password"><div class="credential-warning">${icon("info")}<div><strong>This takes effect immediately and cannot be undone.</strong><p>The password is sent through SSH stdin, is never saved locally, and should be shared securely.</p></div></div><label class="field"><span>New password</span><input name="password" type="password" required autocomplete="new-password"/></label><label class="field"><span>Confirm password</span><input name="confirmation" type="password" required autocomplete="new-password"/></label><div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">Cancel</button><button type="submit" class="button button-danger">Reset password</button></div></form>`, "modal-security");
}

export function renderPackageDetailsModal(): string {
  return renderModalShell("Package details", "APT metadata reported by the remote server.", `<div class="modal-body"><pre class="inspect-output package-details-output">${escapeHtml(state.packageDetailsText || "Loading…")}</pre><div class="modal-actions"><button class="button button-quiet" data-action="close-modal">Close</button><button class="button button-primary" data-action="copy-package-details">${icon("copy")} Copy</button></div></div>`, "modal-inspect");
}

export function renderCommandModal(): string {
  const command = state.editingCommand;
  const snippets = !state.activeWorkspaceTabId && state.libraryPage === "snippets";
  const title = snippets ? command ? "Edit snippet" : "New snippet" : command ? "Edit saved command" : "Save a command";
  return renderModalShell(title, "", `<form class="modal-body form-stack" data-form="${snippets ? "snippet" : "command"}" data-connection-id="${escapeHtml(command?.id ?? "new")}">
    <label class="field"><span>Name</span><input name="name" required value="${escapeHtml(command?.name ?? "")}" placeholder="Show service status" /></label>
    <label class="field"><span>Command or shell script</span><textarea name="command" required rows="6" spellcheck="false" placeholder="systemctl status nginx">${escapeHtml(command?.command ?? "")}</textarea></label>
    <label class="field"><span>Parameter labels <small>Optional</small></span><textarea name="parameters" rows="3" spellcheck="false" placeholder="Service name">${escapeHtml(command?.parameters?.join("\n") ?? "")}</textarea><small class="field-hint">Add one label per line. The script receives values as <code>$1</code>, <code>$2</code>, and so on.</small></label>
    <label class="favorite-check"><input type="checkbox" name="acceptsPaths" ${command?.acceptsPaths ? "checked" : ""} /><span></span>Accept remote paths from Files</label>
    <p class="field-hint">Selected paths follow any parameter values in the script’s argument list. Scripts with arguments run using <code>sh</code>.</p>
    ${snippets ? `<label class="field"><span>Available on</span><select name="serverId"><option value="">All hosts</option>${state.snapshot.servers.map(host => `<option value="${escapeHtml(host.id)}"${host.id === command?.serverId ? " selected" : ""}>${escapeHtml(host.name)}</option>`).join("")}</select></label>`
      : `<label class="favorite-check"><input type="checkbox" name="global" ${command && !command.serverId ? "checked" : ""}/><span></span>Available on every server</label>`}
    ${snippets ? '<p class="monitor-error" data-snippet-error role="alert" hidden></p>' : ""}
    <div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">Cancel</button><button class="button button-primary" type="submit">Save ${snippets ? "snippet" : "command"}</button></div>
  </form>`);
}

export function renderTunnelModal(): string {
  const tunnel = state.editingTunnel;
  const hostId = tunnel?.serverId ?? state.activeServerId;
  const host = state.snapshot.servers.find(server => server.id === hostId);
  const hostField = host ? `<p class="field-hint">SSH host · ${escapeHtml(host.name)}</p>` :
    `<label class="field"><span>SSH host</span><select name="serverId" required><option value="">Choose a host</option>${state.snapshot.servers.map(server => `<option value="${escapeHtml(server.id)}">${escapeHtml(server.name)}</option>`).join("")}</select></label>`;
  return renderModalShell(tunnel ? "Edit SSH tunnel" : "Add SSH tunnel", "", `<form class="modal-body form-stack" data-form="tunnel">${hostField}<label class="field"><span>Name</span><input name="name" required value="${escapeHtml(tunnel?.name ?? "")}" placeholder="Production database"/></label><label class="field"><span>Type</span><select name="kind"><option value="local" ${tunnel?.kind === "local" ? "selected" : ""}>Reach a remote service (Local)</option><option value="remote" ${tunnel?.kind === "remote" ? "selected" : ""}>Share a local service (Remote)</option><option value="socks" ${tunnel?.kind === "socks" ? "selected" : ""}>Browse through the host (SOCKS5)</option></select></label><div class="form-grid"><label class="field"><span>Bind host</span><input name="bindHost" required value="${escapeHtml(tunnel?.bindHost ?? "127.0.0.1")}"/></label><label class="field"><span>Bind port</span><input name="bindPort" type="number" min="1" max="65535" required value="${tunnel?.bindPort ?? 5433}"/></label><label class="field"><span>Target host</span><input name="targetHost" value="${escapeHtml(tunnel?.targetHost ?? "127.0.0.1")}" placeholder="Ignored for SOCKS"/></label><label class="field"><span>Target port</span><input name="targetPort" type="number" min="1" max="65535" value="${tunnel?.targetPort ?? 5432}"/></label></div><div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">Cancel</button><button class="button button-primary">Save tunnel</button></div></form>`, "modal-small");
}

export function renderServerModal(): string {
  const server = state.editingServer;
  const auth = server?.authMethod ?? "password";
  const group = server ? server.groupName ?? "" : state.newServerFolder;
  const showFolderOptions = group || server?.folderInheritance || Object.values(effectiveFolderDefaults(group)).some(value => value != null);
  const linked = auth === "openSsh";
  const usesUsername = !linked && auth !== "sshAgent";
  const bastions = state.snapshot.servers.filter(candidate => candidate.authMethod !== "openSsh" && candidate.id !== server?.id && !profileRouteContains(candidate, server?.id));
  const folders = [...new Set([...(state.snapshot.connectionFolders ?? []), ...state.snapshot.servers.flatMap(item => item.groupName ? [item.groupName] : [])])];
  const methods = [["password", "Password"], ["privateKey", "Private key"], ["sshAgent", "SSH agent"], ["openSsh", "OpenSSH config"]] as const;
  return renderModalShell(server ? "Edit connection" : "New SSH connection", "", `
    <form data-form="server" data-connection-id="${escapeHtml(server?.id ?? "new")}" novalidate>
      <div class="modal-body connection-fields">
        <section class="connection-form-panel" aria-labelledby="connection-endpoint-title">
        <h3 id="connection-endpoint-title">Connection</h3>
        <label class="field"><span>Display name <small>Optional</small></span><input name="name" value="${escapeHtml(server?.name ?? "")}" placeholder="e.g. Production API"/></label>
        <div class="connection-endpoint" data-managed-endpoint ${linked ? "hidden" : ""}>
          <label class="field"><span>Host or IP</span><input name="host" ${linked ? "disabled" : "required autofocus"} autocapitalize="none" spellcheck="false" value="${escapeHtml(linked ? "" : server?.host ?? "")}" placeholder="server.example.com"/></label>
          <label class="field"><span>Port</span><input name="port" type="number" min="1" max="65535" value="${server?.port ?? 22}" ${linked ? "disabled" : "required"}/></label>
        </div>
        <div class="connection-auth-grid">
        <label class="field"><span>Authentication</span><select name="authMethod">${methods.map(([method, label]) => `<option value="${method}" ${auth === method ? "selected" : ""}>${label}</option>`).join("")}</select></label>
        <label class="field" data-managed-username ${usesUsername ? "" : "hidden"}><span>Username</span><input name="username" ${usesUsername ? "required" : "disabled"} value="${escapeHtml(server?.username ?? "")}" placeholder="e.g. deploy"/></label>
        </div>
        <div class="auth-fields" data-auth-fields>${renderAuthFields(server, auth)}</div>
        </section>
        <section class="connection-form-panel connection-form-options" aria-labelledby="connection-options-title">
        <h3 id="connection-options-title">Options</h3>
        <details class="connection-options" data-managed-route ${linked ? "hidden" : ""} ${server?.jumpHostId ? "open" : ""}><summary>${icon("chevron")} Connection route</summary>
          <div class="form-stack"><label class="field"><span>Jump host</span><select name="jumpHostId"><option value="">Direct connection</option>${bastions.map(candidate => `<option value="${escapeHtml(candidate.id)}" ${server?.jumpHostId === candidate.id ? "selected" : ""}>${escapeHtml(profileRouteLabel(candidate))}</option>`).join("")}</select></label>
          <label class="field"><span>Sudo password <small>Optional</small></span><input name="sudoPassword" type="password" autocomplete="new-password" placeholder="For protected server actions"/></label></div>
        </details>
        <details class="connection-options" data-connection-appearance ${server?.appearance ? "open" : ""}><summary>${icon("chevron")} Connection appearance</summary>
          <div class="form-grid">
            <label class="field"><span>Connection label</span><input name="appearanceLabel" maxlength="24" value="${escapeHtml(server?.appearance?.label ?? "")}" placeholder="Production"/></label>
            <label class="field"><span>Accent color</span><select name="appearanceAccent">${CONNECTION_ACCENTS.map(([value, name]) => `<option value="${value}" ${(server?.appearance?.accent ?? "") === value ? "selected" : ""}>${name}</option>`).join("")}</select></label>
          </div>
          <p class="field-hint">Shown in the connection library and on workspace tabs.</p>
        </details>
        <details class="connection-options" ${showFolderOptions ? "open" : ""}><summary>${icon("chevron")} Folder, tags and notes</summary><div class="form-stack">
          <label class="field"><span>Folder</span><input name="groupName" list="connection-groups" value="${escapeHtml(group)}" placeholder="${escapeHtml(state.snapshot.defaultConnectionFolder ?? "Default")}"/><datalist id="connection-groups">${folders.map(folder => `<option value="${escapeHtml(folder)}"></option>`).join("")}</datalist></label>
          ${renderFolderInheritance(group, auth, server?.folderInheritance, !server)}
          <label class="field"><span>Tags <small>Comma separated</small></span><input name="tags" value="${escapeHtml(server?.tags.join(", ") ?? "")}" placeholder="production, api"/></label>
          <label class="field"><span>Notes</span><textarea name="notes" rows="3">${escapeHtml(server?.notes ?? "")}</textarea></label>
          <label class="favorite-check"><input type="checkbox" name="favorite" ${server?.favorite ? "checked" : ""}/><span></span>Favorite connection</label>
        </div></details>
        </section>
        <div class="connection-form-error inline-error" data-connection-error role="alert" hidden></div>
      </div>
      <div class="connection-form-footer">
        <button type="button" class="text-button" data-action="import-ssh-config">${icon("download")} Import SSH config</button>
        <div class="modal-actions-right"><button type="button" class="button button-quiet" data-action="close-modal">Cancel</button><button type="button" class="button button-quiet" data-action="save-and-test">${linked ? "Save & open" : "Save & test"}</button><button type="submit" class="button button-primary">${server ? "Save changes" : "Save connection"}</button></div>
      </div>
    </form>`, "modal-server");
}

export function profileRouteContains(profile: ServerProfile, serverId?: string): boolean {
  if (!serverId) return false;
  const seen = new Set<string>();
  let current: ServerProfile | undefined = profile;
  while (current && !seen.has(current.id)) {
    if (current.id === serverId) return true;
    seen.add(current.id);
    current = state.snapshot.servers.find((candidate) => candidate.id === current?.jumpHostId);
  }
  return false;
}

export function profileRouteLabel(profile: ServerProfile): string {
  const names: string[] = [];
  const seen = new Set<string>();
  let current: ServerProfile | undefined = profile;
  while (current && !seen.has(current.id)) {
    names.push(current.name);
    seen.add(current.id);
    current = state.snapshot.servers.find((candidate) => candidate.id === current?.jumpHostId);
  }
  return names.reverse().join(" → ");
}

function renderAuthFields(server: ServerProfile | null, auth: ServerProfile["authMethod"]): string {
  switch (auth) {
    case "openSsh":
      return `<label class="field"><span>OpenSSH host alias</span><input name="openSshAlias" required autofocus value="${escapeHtml(server?.openSsh?.alias ?? "")}" placeholder="work-server" autocapitalize="none" spellcheck="false"/></label>
        <label class="field"><span>SSH config file <small>Optional</small></span><input name="openSshConfigPath" value="${escapeHtml(server?.openSsh?.configPath ?? "")}" placeholder="~/.ssh/config" spellcheck="false"/></label>
        <label class="field"><span>Connection sharing</span><select name="openSshSharing"><option value="shared">Share with Files and SSH tunnels</option><option value="config" ${server?.openSsh?.shareConnection === false ? "selected" : ""}>Use configured multiplexing (terminal only)</option></select><small class="field-hint">OpenSSH handles authentication in the terminal.</small></label>
        <details class="connection-options"${server?.openSsh?.identityPath || server?.openSsh?.certificatePath || server?.openSsh?.forwardAgent !== undefined ? " open" : ""}>
          <summary>${icon("chevron")} Keys, certificates and agent forwarding</summary>
          <div class="form-stack">
            <label class="field"><span>Identity file <small>Optional</small></span><input name="openSshIdentityPath" value="${escapeHtml(server?.openSsh?.identityPath ?? "")}" placeholder="~/.ssh/id_ed25519" spellcheck="false"/></label>
            <label class="field"><span>OpenSSH user certificate <small>Optional</small></span><input name="openSshCertificatePath" value="${escapeHtml(server?.openSsh?.certificatePath ?? "")}" placeholder="~/.ssh/id_ed25519-cert.pub" spellcheck="false"/></label>
            <label class="field"><span>Agent forwarding</span><select name="openSshForwardAgent"><option value="">Use SSH config</option><option value="no"${server?.openSsh?.forwardAgent === false ? " selected" : ""}>Off</option><option value="yes"${server?.openSsh?.forwardAgent === true ? " selected" : ""}>On for this host</option></select><small class="field-hint">On lets this host request signatures from your local agent.</small></label>
          </div>
        </details>`;
    case "sshAgent":
      return `<label class="field"><span>SSH identity</span><select name="identityId" required><option value="">Choose an identity…</option>${state.snapshot.identities.filter(identity => identity.provider === "sshAgent").map(identity => `<option value="${escapeHtml(identity.id)}" ${server?.identityId === identity.id ? "selected" : ""}>${escapeHtml(identity.name)} (${escapeHtml(identity.username)})</option>`).join("")}</select><small class="field-hint">The identity provides the username. Manage identities in Settings → Connections.</small></label>`;
    case "privateKey":
      return `<label class="field"><span>Private key</span><select name="keyPath"><option value="">Choose a key…</option>${state.snapshot.sshKeys.map(key => `<option value="${escapeHtml(key.path)}" ${server?.keyPath === key.path ? "selected" : ""}>${escapeHtml(key.name)} · ${escapeHtml(key.kind)}</option>`).join("")}</select></label>
        <label class="field"><span>Or enter a key path</span><input name="customKeyPath" value="${escapeHtml(server?.keyPath && !state.snapshot.sshKeys.some(key => key.path === server.keyPath) ? server.keyPath : "")}" placeholder="~/.ssh/id_ed25519"/></label>
        <label class="field"><span>Key passphrase <small>Optional</small></span><input name="keyPassphrase" type="password" autocomplete="new-password" placeholder="${server ? "Leave blank to keep the saved passphrase" : "For encrypted keys"}"/></label>`;
    case "password": {
      const reference = server?.passwordReference;
      return `<label class="field"><span>Password source</span><select name="passwordProvider">
        <option value="ask">${server?.authMethod === "password" && !reference ? "Use saved password or ask" : "Ask when connecting"}</option>
        <option value="local">Encrypted vault</option>
        <option value="onePassword" ${reference?.provider === "onePassword" ? "selected" : ""}>1Password CLI</option>
        <option value="bitwarden" ${reference?.provider === "bitwarden" ? "selected" : ""}>Bitwarden CLI</option>
      </select></label>
      <label class="field" data-password-reference ${reference ? "" : "hidden"}><span>Password reference</span><input name="passwordReference" value="${escapeHtml(reference?.reference ?? "")}" placeholder="op://vault/item/password or Bitwarden item UUID" ${reference ? "required" : "disabled"} autocomplete="off" spellcheck="false"/><small class="field-hint">Sign in to the provider CLI before connecting. Ternway saves the reference.</small></label>
      <label class="field" data-password-vault hidden><span>Password</span><input name="password" type="password" disabled autocomplete="current-password" placeholder="${server ? "Leave blank to keep the saved password" : "Password to save in your vault"}"/></label>`;
    }
  }
}

export function syncPasswordSource(form: HTMLFormElement): void {
  const source = form.querySelector<HTMLSelectElement>('[name="passwordProvider"]')?.value;
  if (!source) return;
  for (const [selector, visible] of [
    ["[data-password-vault]", source === "local"],
    ["[data-password-reference]", source === "onePassword" || source === "bitwarden"],
  ] as const) {
    const group = form.querySelector<HTMLElement>(selector)!;
    const input = group.querySelector("input")!;
    group.hidden = !visible;
    input.disabled = !visible;
    input.required = visible && selector === "[data-password-reference]";
  }
}

export function renderServiceModal(): string {
  if (!state.serviceDetails) return renderModalShell("Service details", "Loading the unit profile…", `<div class="modal-body"><div class="view-loading"><div class="spinner"></div></div></div>`, "modal-service");
  return renderModalShell(escapeHtml(state.serviceDetails.name), "Unit properties and its latest journal entries.", `<div class="modal-body service-details"><div class="service-properties">${state.serviceDetails.properties.map(([key, value]) => `<div><span>${escapeHtml(key)}</span><strong>${escapeHtml(value)}</strong></div>`).join("")}</div>${state.serviceDetails.unitFile ? `<div class="unit-file"><span>Unit file</span><code>${escapeHtml(state.serviceDetails.unitFile)}</code></div>` : ""}<div class="detail-log-label">Recent journal</div><pre class="log-output detail-log">${escapeHtml(state.serviceDetails.journal || "No recent journal entries.")}</pre><div class="modal-actions"><button class="button button-quiet" data-action="close-modal">Close</button><div class="modal-actions-right"><button class="button button-quiet" data-service-action="enable" data-service="${escapeHtml(state.serviceDetails.name)}">Enable</button><button class="button button-primary" data-service-action="restart" data-service="${escapeHtml(state.serviceDetails.name)}">${icon("restart")} Restart</button></div></div></div>`, "modal-service");
}

export function renderFolderModal(): string {
  return renderModalShell("Create folder", `A new folder inside ${escapeHtml(state.remotePath)}`, `<form class="modal-body form-stack" data-form="folder"><label class="field"><span>Folder name</span><input name="name" required autofocus placeholder="logs"/></label><div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">Cancel</button><button type="submit" class="button button-primary">Create folder</button></div></form>`, "modal-small");
}

export function renderDockerModal(): string {
  return renderModalShell("Create container", "A compact form for the common Docker run options.", `<form class="modal-body form-stack" data-form="docker"><div class="form-grid"><label class="field field-wide"><span>Image</span><input name="image" required placeholder="nginx:latest"/></label><label class="field"><span>Name</span><input name="name" placeholder="web"/></label><label class="field"><span>Restart policy</span><select name="restartPolicy"><option value="no">No restart</option><option value="unless-stopped">Unless stopped</option><option value="always">Always</option><option value="on-failure">On failure</option></select></label><label class="field field-wide"><span>Command <small>optional</small></span><input name="command" placeholder="npm run start"/></label><label class="field field-wide"><span>Ports <small>one per line · host:container</small></span><textarea name="ports" rows="2" placeholder="8080:80"></textarea></label><label class="field field-wide"><span>Environment <small>one KEY=value per line</small></span><textarea name="environment" rows="2" placeholder="NODE_ENV=production"></textarea></label><label class="field field-wide"><span>Volumes <small>one per line · host:container</small></span><textarea name="volumes" rows="2" placeholder="/srv/app:/app"></textarea></label><label class="field field-wide"><span>Networks <small>one per line</small></span><input name="networks" placeholder="bridge"/></label><label class="field"><span>Memory limit <small>optional</small></span><input name="memoryLimit" placeholder="512m"/></label><label class="field"><span>CPU limit <small>optional</small></span><input name="cpuLimit" placeholder="1.5"/></label></div><div class="inline-form-options"><label class="favorite-check"><input type="checkbox" name="detached" checked/><span></span>Run detached</label><label class="favorite-check"><input type="checkbox" name="removeOnExit"/><span></span>Remove on exit</label></div><div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">Cancel</button><button type="submit" class="button button-primary">Create container</button></div></form>`, "modal-docker");
}

export function renderComposeScaleModal(): string {
  const project = state.composeScaleProject;
  if (!project) return "";
  const serviceOptions = project.services.map((service) => `<option value="${escapeHtml(service)}">${escapeHtml(service)}</option>`).join("");
  return renderModalShell("Scale Compose service", `Choose how many replicas to run in ${escapeHtml(project.name)}.`, `<form class="modal-body form-stack" data-form="compose-scale"><label class="field"><span>Service</span><select name="service" required>${serviceOptions}</select></label><label class="field"><span>Replicas</span><input name="replicas" type="number" min="0" step="1" value="2" required autofocus/><small class="field-hint">Use 0 to stop every container for this service.</small></label><div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">Cancel</button><button type="submit" class="button button-primary">Scale service</button></div></form>`, "modal-small");
}

export function renderInspectModal(): string {
  return renderModalShell("Resource inspect", "Raw JSON from the remote container runtime.", `<div class="modal-body"><pre class="inspect-output">${escapeHtml(state.inspectText || "Loading…")}</pre><div class="modal-actions"><button class="button button-quiet" data-action="close-modal">Close</button><button class="button button-primary" data-action="copy-inspect">${icon("copy")} Copy JSON</button></div></div>`, "modal-inspect");
}

export function renderCredentialWarning(): string {
  return `<div class="credential-warning" role="note">${icon("info")}<div><strong>Important: your master password cannot be recovered.</strong><p>Write it down somewhere safe. If you forget it, the only recovery option is a complete reset, which permanently deletes every saved SSH password, key passphrase, and sudo password.</p></div></div>`;
}

export function renderSecurityModal(): string {
  const configured = state.credentialStatus.configured;
  const status = !configured ? "Not set up" : state.credentialStatus.unlocked ? "Unlocked for this session" : "Locked";
  const pages: SettingsPageContent = {
    appearance: renderAppearance,
    terminal: () => `<section class="settings-group" id="settings-terminal" tabindex="-1" aria-labelledby="settings-terminal-title">
          <h3 id="settings-terminal-title">Terminal</h3>
          <div class="settings-row" data-native-terminal><div class="settings-row-copy"><h4>Native Ghostty engine</h4><p>libghostty-vt 1.0.1 processes terminal output and input in the desktop app.</p></div></div>
          ${renderConfigSettings()}
          ${renderConfigEditor()}
        </section>`,
    connections: () => `<section class="settings-group" id="settings-connections" tabindex="-1" aria-labelledby="settings-connections-title">
          <h3 id="settings-connections-title">Connections</h3><div class="settings-row"><div class="settings-row-copy"><h4>Connection library</h4><p>Bulk organization, portable backups and recovered remote edits.</p></div><button class="button button-quiet" data-action="library-tools">Manage library</button></div><div class="settings-row"><div class="settings-row-copy"><h4>Transfer queue</h4><p>Pause, resume and review file transfers.</p></div><button class="button button-quiet" data-action="transfer-queue">View transfers</button></div>
          <div class="settings-row"><div class="settings-row-copy"><h4>SSH identities</h4><p>Manage the SSH agents used by your saved connections.</p></div><button class="button button-quiet" data-action="manage-identities">Manage identities</button></div>
        </section>`,
    security: () => `<section class="settings-group" id="settings-security" tabindex="-1" aria-labelledby="settings-security-title"><h3 id="settings-security-title">Security</h3>
          <div class="settings-row"><div class="settings-row-copy"><h4>Credential vault <span class="settings-status">${status}</span></h4><p>Saved passwords stay encrypted on this device.</p></div><button class="button button-quiet" data-action="change-master-password" ${configured ? "" : "disabled"}>Change master password</button></div>
          ${state.credentialSettingsNotice ? `<div class="security-notice" role="status">${icon("check")}<span>${escapeHtml(state.credentialSettingsNotice)}</span></div>` : ""}
          ${state.credentialSettingsError ? `<div class="inline-error" role="alert">${icon("info")}<span>${escapeHtml(state.credentialSettingsError)}</span></div>` : ""}
          <div class="settings-row"><div class="settings-row-copy"><h4>Lock saved credentials</h4><p>Locks after 15 minutes without activity, on screen lock, or when Ternway loses focus. Running sessions stay connected.</p></div><button class="button button-quiet" data-action="lock-vault">Lock now</button></div>
          <div class="settings-row"><div class="settings-row-copy"><h4>Terminal privacy</h4><p>Clipboard history and saved scrollback are off by default. Enable them in Terminal → Privacy. Raw terminal logs may contain secrets.</p></div><button class="button button-quiet" data-action="clear-private-history">Clear clipboard and logs</button></div>
          <details class="settings-reset"><summary>Credential recovery and reset</summary>${renderCredentialWarning()}<p>Resetting deletes saved secrets and keeps your connection profiles. You can create a new vault when you next save a password.</p><button class="button button-danger" data-action="reset-credentials" ${configured ? "" : "disabled"}>${icon("trash")} Reset saved credentials</button></details>
        </section>`,
    updates: () => `<div class="settings-group" id="settings-updates" tabindex="-1" role="region" aria-label="Updates">${renderUpdateSection()}</div>`,
    about: () => `<section class="settings-group" id="settings-about" aria-label="About Ternway">${renderAboutContent(true)}</section>`,
  };
  return renderModalShell("Settings", "", `${renderSettingsPages(state.settingsPage, pages)}<div class="settings-footer"><button class="button button-primary" data-action="close-modal">Done</button></div>`, "modal-settings settings-dialog", tipButton(state.settingsPage === "about"));
}

export function renderMasterPasswordModal(): string {
  const mode = state.masterPasswordPrompt?.mode ?? "unlock";
  const setup = mode === "setup";
  const promptError = state.masterPasswordPrompt?.error;
  return renderModalShell(setup ? "Create a master password" : "Unlock saved credentials", setup ? "Protect your local credential vault before continuing." : "Enter your master password to continue the pending operation.", `<form class="modal-body form-stack" data-form="master-password">${renderCredentialWarning()}${promptError ? `<div class="inline-error">${icon("info")}<span>${escapeHtml(promptError)}</span></div>` : ""}<label class="field"><span>Master password</span><input name="masterPassword" type="password" required autocomplete="${setup ? "new-password" : "current-password"}" placeholder="At least 8 characters"/></label>${setup ? `<label class="field"><span>Confirm master password</span><input name="confirmPassword" type="password" required autocomplete="new-password" placeholder="Enter it again"/></label>` : ""}<div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">Cancel</button><button type="submit" class="button button-primary">${setup ? "Protect credentials" : "Unlock and continue"}</button></div></form>`, "modal-security");
}

export function renderChangePasswordModal(): string {
  return renderModalShell("Change master password", "Verify the current password, then re-encrypt every saved credential with the new one.", `<form class="modal-body form-stack" data-form="change-password">${renderCredentialWarning()}${state.credentialSettingsError ? `<div class="inline-error">${icon("info")}<span>${escapeHtml(state.credentialSettingsError)}</span></div>` : ""}<label class="field"><span>Current master password</span><input name="currentPassword" type="password" required autocomplete="current-password"/></label><div class="form-divider"><span>New password</span></div><label class="field"><span>New master password</span><input name="newPassword" type="password" required autocomplete="new-password" placeholder="At least 8 characters"/></label><label class="field"><span>Confirm new password</span><input name="confirmPassword" type="password" required autocomplete="new-password"/></label><div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">Cancel</button><button type="submit" class="button button-primary">Re-encrypt credentials</button></div></form>`, "modal-security");
}

export function renderResetCredentialsModal(): string {
  return renderModalShell("Reset all saved credentials", "This permanently removes every saved secret from this device.", `<form class="modal-body form-stack" data-form="reset-credentials">${renderCredentialWarning()}${state.credentialSettingsError ? `<div class="inline-error">${icon("info")}<span>${escapeHtml(state.credentialSettingsError)}</span></div>` : ""}<label class="field"><span>Master password</span><input name="masterPassword" type="password" required autocomplete="current-password"/></label><label class="field"><span>Type RESET to confirm</span><input name="confirmation" required autocomplete="off" placeholder="RESET"/></label><div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">Keep credentials</button><button type="submit" class="button button-danger">Delete saved credentials</button></div></form>`, "modal-security");
}

export function renderAuthFieldsForForm(form: HTMLFormElement): void {
  const auth = (form.elements.namedItem("authMethod") as HTMLSelectElement).value as ServerProfile["authMethod"];
  const linked = auth === "openSsh";
  const username = form.querySelector<HTMLInputElement>('[name="username"]')!;
  const managedUsername = !linked && auth !== "sshAgent";
  username.closest<HTMLElement>("[data-managed-username]")!.hidden = !managedUsername;
  username.disabled = !managedUsername;
  username.required = managedUsername;
  const endpoint = form.querySelector<HTMLElement>("[data-managed-endpoint]")!;
  endpoint.hidden = linked;
  endpoint.querySelectorAll("input").forEach(field => { field.disabled = linked; field.required = !linked; });
  form.querySelector<HTMLElement>("[data-managed-route]")!.hidden = linked;
  const test = form.querySelector<HTMLButtonElement>('[data-action="save-and-test"]')!;
  test.textContent = linked ? "Save & open" : "Save & test";
  const fields = form.querySelector<HTMLElement>("[data-auth-fields]")!;
  fields.innerHTML = renderAuthFields(state.editingServer, auth);
  syncFolderInheritance(form);
  enhanceSelects(root, fields);
}

function renderConfigSettings(): string {
  const { path, errors, ignored, profiles } = state.terminalConfig;
  const profileNames = [...profiles.keys()];
  const profileList = `<p class="config-profiles">${profileNames.length ? `Profiles: ${profileNames.map((name) => `<code>${escapeHtml(name)}</code>`).join(" ")}` : "No profiles yet. Create one below to override settings for selected hosts."}</p>`;
  const problems = errors.length ? `<ul class="config-problems">${errors.map((error) => `<li>${escapeHtml(error)}</li>`).join("")}</ul>` : "";
  const unsupported = ignored.length
    ? `<details class="config-ignored"><summary>${ignored.length} setting${ignored.length === 1 ? "" : "s"} not supported yet</summary><ul>${ignored.map((item) => `<li><code>${escapeHtml(item)}</code></li>`).join("")}</ul></details>`
    : "";
  return `<section class="settings-section settings-section-stacked" aria-labelledby="config-settings-title"><div class="settings-section-copy"><h4 id="config-settings-title">Configuration file</h4><p>Terminal settings use Ghostty's config format and include your Ghostty config. Changes apply when the file is saved.</p><code class="config-path">${escapeHtml(path || "not loaded")}</code>${profileList}${problems}${unsupported}</div><div class="config-actions"><button class="button button-quiet" type="button" data-action="open-config">Open config file</button><button class="button button-quiet" type="button" data-action="reload-config">Reload</button></div></section>`;
}

function renderIdentitiesModal(): string {
  return renderModalShell("SSH identities", "Reuse an agent identity across connections. Private keys remain with your SSH agent or password manager.", `<div class="modal-body form-stack">${state.snapshot.identities.map(i => `<div class="identity-row"><div><strong>${escapeHtml(i.name)}</strong><p>${escapeHtml(i.username)} · ${escapeHtml(i.reference)}</p></div><button class="button button-quiet" data-action="delete-identity" data-identity-id="${escapeHtml(i.id)}" aria-label="Delete ${escapeHtml(i.name)}">Delete</button></div>`).join("") || `<p>No identities yet. Use your system SSH agent or configure an agent socket below.</p>`}<form class="form-stack" data-form="identity"><label class="field"><span>Name</span><input name="name" required placeholder="Work SSH agent"/></label><label class="field"><span>SSH username</span><input name="username" required placeholder="alice"/></label><label class="field"><span>Agent endpoint</span><input name="reference" required value="env:SSH_AUTH_SOCK" placeholder="env:SSH_AUTH_SOCK or an absolute socket path" spellcheck="false"/><small class="field-hint">Uses the standard SSH-agent protocol. The system endpoint reads SSH_AUTH_SOCK when you connect; an explicit socket works with OpenSSH and compatible agents. The agent handles key access and signing approval.</small></label><div class="security-actions"><button type="button" class="button button-quiet" data-action="use-system-ssh-agent">Use system agent</button><button type="button" class="button button-quiet" data-action="check-ssh-agent">Check agent</button></div><details class="connection-options"><summary>Agent shortcuts</summary><button type="button" class="button button-quiet" data-action="find-onepassword-agent">Find 1Password socket</button><p>This only fills the endpoint. All agents use the same signing flow.</p></details><p data-agent-status role="status" aria-live="polite"></p><div data-identity-error class="connection-form-error inline-error" role="alert" hidden></div><div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">Close</button><button type="submit" class="button button-primary">Create identity</button></div></form></div>`, "modal-security");
}

function renderSshPasswordModal(): string {
  const prompt = state.sshPasswordPrompt;
  if (!prompt) return "";
  const server = state.snapshot.servers.find(item => item.id === prompt.serverId);
  const target = server ? `${server.username}@${server.host}:${server.port}` : "your SSH connection";
  return renderModalShell("SSH password", escapeHtml(target), `<form class="modal-body form-stack" data-form="ssh-password" data-connection-id="${escapeHtml(prompt.serverId)}"><p>${escapeHtml(prompt.message)}</p><label class="field"><span>SSH password</span><input name="password" type="password" required autofocus autocomplete="current-password"/></label><label class="favorite-check"><input name="remember" type="checkbox"/><span></span>Save in the encrypted vault</label><p class="field-hint">Otherwise, keep it in memory until you disconnect or quit Ternway. Your SSH password is separate from your vault master password.</p><div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">Cancel</button><button type="submit" class="button button-primary">Connect</button></div></form>`, "modal-security");
}

function renderSshImportModal(): string {
  return renderModalShell("Import connections", "Add hosts or refresh connections from an SSH configuration file.", renderSshImportForm(
    state.snapshot.defaultConnectionFolder ?? "Default",
    state.snapshot.connectionFolders ?? [],
    state.snapshot.identities.filter(identity => identity.provider === "sshAgent"),
  ), "modal-ssh-import");
}
