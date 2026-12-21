import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { icon } from "../icons";
import { errorText } from "./command-client";
import { escapeHtml } from "./format";
import { quoteShell } from "./library-access";
import { requestTextInput } from "./modals";
import { render } from "./render";
import { invokeCommand, setError } from "./session";
import { state } from "./state";
import { openLocalTool, openMoshTerminal, openTmuxTerminal, openX11Terminal } from "./terminal";
import { selectLocalWorkspace, selectServer, setView } from "./workspace";
import { showToast } from "./toasts";

interface TmuxSession {
  id: string;
  name: string;
  windows: number;
  attached: boolean;
}

let sessions: TmuxSession[] = [];
let tmuxServerId: string | null = null;

function focusedServerId(): string | null {
  const pane = state.terminalTabs.find(tab => tab.id === state.activeTerminalTabId && tab.serverId !== "local");
  return pane?.serverId ?? state.activeServerId;
}

export async function openMosh(hostId?: string): Promise<void> {
  const serverId = hostId ?? focusedServerId();
  if (!serverId) return;
  if (hostId) {
    await selectServer(hostId, false, false);
    if (state.activeServerId !== hostId) return;
    await setView("terminal", false);
  }
  await openMoshTerminal(serverId);
}

export async function openX11(): Promise<void> {
  const serverId = focusedServerId();
  if (serverId) await openX11Terminal(serverId);
}

export async function openTmuxSessions(): Promise<void> {
  const serverId = focusedServerId();
  const workspaceId = state.activeWorkspaceTabId;
  if (!serverId) return;
  try {
    const available = await invokeCommand<TmuxSession[]>("list_tmux_sessions", { serverId });
    if (state.activeWorkspaceTabId !== workspaceId || focusedServerId() !== serverId) return;
    sessions = available;
    tmuxServerId = serverId;
    state.modal = "tmux";
    render();
  } catch (error) { setError(error); }
}

export function tmuxSessionList(): string {
  return `<div class="modal-body form-stack">
    ${sessions.length ? `<div class="panel access-rows">${sessions.map(session => `<div>
      <div><strong>${escapeHtml(session.name)}</strong><small>${session.windows} ${session.windows === 1 ? "window" : "windows"} · ${session.attached ? "Attached" : "Detached"}</small></div>
      <button type="button" class="button button-quiet" data-action="attach-tmux" data-tmux-id="${escapeHtml(session.id)}">Attach</button></div>`).join("")}</div>`
      : '<p>No tmux sessions on this host.</p>'}
    <div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">Close</button>
      <button type="button" class="button button-primary" data-action="new-tmux">${icon("plus")} New session</button></div>
  </div>`;
}

export async function attachTmux(id?: string): Promise<void> {
  if (!tmuxServerId || state.modal !== "tmux") return;
  const serverId = tmuxServerId;
  const workspaceId = state.activeWorkspaceTabId;
  const session = id ? sessions.find(item => item.id === id) : undefined;
  if (id && !session) return;
  state.modal = null;
  render();
  if (session) {
    await openTmuxTerminal(serverId, session.name, false);
    return;
  }
  const name = (await requestTextInput({ title: "New tmux session", label: "Session name", defaultValue: "work" }))?.trim();
  if (!name || workspaceId !== state.activeWorkspaceTabId) return;
  if (!/^[\p{L}\p{N}_ -]{1,60}$/u.test(name)) { showToast("Use up to 60 letters, digits, spaces, underscores or hyphens.", "info"); return; }
  await openTmuxTerminal(serverId, name, true);
}

export async function openEternalTerminal(): Promise<void> {
  const serverId = focusedServerId();
  const workspaceId = state.activeWorkspaceTabId;
  if (!serverId) return;
  try {
    const command = await invoke<string>("eternal_terminal_command", { serverId });
    if (state.activeWorkspaceTabId === workspaceId && focusedServerId() === serverId) await openLocalTool(command, "Eternal Terminal");
  } catch (error) { setError(error); }
}

export function parseSshDestination(input: string): { endpoint: string; port?: string } | undefined {
  const match = input.trim().match(/^(?:([a-zA-Z0-9_][a-zA-Z0-9_.-]*)@)?(\[[a-fA-F0-9:.%a-zA-Z_-]+\]|[a-zA-Z0-9_][a-zA-Z0-9_.-]*)(?::([0-9]+))?$/);
  if (match) {
    const [, user, host, port] = match;
    if (port && (Number(port) < 1 || Number(port) > 65535)) return;
    return { endpoint: `${user ? user + "@" : ""}${host.replace(/^\[|\]$/g, "")}`, port };
  }
  const ipv6 = input.trim().match(/^(?:([a-zA-Z0-9_][a-zA-Z0-9_.-]*)@)?([a-fA-F0-9.]*:[a-fA-F0-9:.]+)$/);
  if (ipv6) {
    try { new URL(`ssh://[${ipv6[2]}]`); } catch { return; }
    return { endpoint: `${ipv6[1] ? ipv6[1] + "@" : ""}${ipv6[2]}` };
  }
}

export async function quickConnect(target?: string): Promise<void> {
  const input = target ?? await requestTextInput({ title: "Quick connect", label: "SSH destination", defaultValue: "", placeholder: "user@host:port" });
  if (!input) return;
  const destination = parseSshDestination(input);
  if (!destination) { showToast("Enter an SSH host, an alias, or user@host:port.", "info"); return; }
  await selectLocalWorkspace(false);
  await openLocalTool(`/usr/bin/ssh${destination.port ? ` -p ${destination.port}` : ""} -- ${quoteShell(destination.endpoint)}`, destination.endpoint);
}

export async function generateSshKey(): Promise<void> {
  const type = await requestTextInput({
    title: "Generate an SSH key", label: "Key type", defaultValue: "Ed25519", choices: ["Ed25519", "ECDSA", "RSA", "FIDO2 Ed25519", "FIDO2 ECDSA"],
  });
  const keyTypes: Record<string, { args: string; filename: string }> = {
    Ed25519: { args: "-t ed25519", filename: "id_ed25519" },
    ECDSA: { args: "-t ecdsa -b 256", filename: "id_ecdsa" },
    RSA: { args: "-t rsa -b 4096", filename: "id_rsa" },
    "FIDO2 Ed25519": { args: "-t ed25519-sk", filename: "id_ed25519_sk" },
    "FIDO2 ECDSA": { args: "-t ecdsa-sk", filename: "id_ecdsa_sk" },
  };
  const key = type && keyTypes[type];
  if (!key) return;
  try {
    const path = await save({ title: "Save the SSH key", defaultPath: key.filename });
    if (!path) return;
    await selectLocalWorkspace(false);
    await openLocalTool(`/usr/bin/ssh-keygen ${key.args} -f ${quoteShell(path)}`, `New ${type} key`);
  } catch (error) { showToast(errorText(error), "info"); }
}
