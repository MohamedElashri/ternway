import { invoke } from "@tauri-apps/api/core";
import { icon } from "../icons";
import type { CommandResult, SavedCommand, ServerProfile } from "../types";
import { copyText, openFileScript } from "./actions/admin";
import { errorText, OperationCancelledError } from "./command-client";
import { renderCommandResults } from "./command-results";
import { escapeHtml } from "./format";
import { confirm } from "./modals";
import { render } from "./render";
import { isParameterizedScript, parameterLabels } from "./saved-scripts";
import { invokeCommand, setError } from "./session";
import { root, state } from "./state";
import { pasteIntoFocused } from "./terminal";
import { showToast } from "./toasts";
import { selectServer, setView } from "./workspace";

let snippets: SavedCommand[] = [];
let loading = false;
let listError = "";
let listRequest = 0;
let selection: string | null = null;
let query = "";
let running = false;
let saving = false;
let result: CommandResult | undefined;
let runHost = "";
let runValues: string[] = [];

export const snippetsPageIsOpen = (): boolean => !state.activeWorkspaceTabId && state.libraryPage === "snippets";

const canInsert = (snippet: SavedCommand): boolean => !isParameterizedScript(snippet) && !/[\x00-\x1f\x7f]/u.test(snippet.command);

function scopeLabel(snippet: SavedCommand): string {
  if (!snippet.serverId) return "All hosts";
  return state.snapshot.servers.find(host => host.id === snippet.serverId)?.name ?? "Unavailable host";
}

function renderList(): string {
  if (loading) return '<p class="hosts-empty" role="status">Loading snippets…</p>';
  if (listError) return `<p class="monitor-error" role="alert">${escapeHtml(listError)}</p>`;
  const search = query.trim().toLowerCase();
  const matched = snippets.filter(snippet => [snippet.name, snippet.command, scopeLabel(snippet)].some(value => value.toLowerCase().includes(search)));
  return matched.length ? matched.map(snippet => `<button type="button" class="utility-item-button snippet-item" data-action="snippet-select" data-snippet-id="${escapeHtml(snippet.id)}" aria-pressed="${snippet.id === selection}">
    ${icon("terminalSmall")}<span><strong>${escapeHtml(snippet.name)}</strong><small>${escapeHtml(scopeLabel(snippet))}</small></span></button>`).join("") : `<p class="hosts-empty">${snippets.length ? "No snippets match your search." : "Save a command or shell script to use it again."}</p>`;
}

function matchingHosts(snippet: SavedCommand): ServerProfile[] {
  return state.snapshot.servers.filter(host => !snippet.serverId || snippet.serverId === host.id);
}

function renderDetail(snippet: SavedCommand): string {
  const id = escapeHtml(snippet.id);
  const hosts = matchingHosts(snippet);
  const resultOutput = result ? renderCommandResults([result]) : "";
  return `<article class="panel snippet-detail">
    <div class="utility-panel-heading"><h2>${escapeHtml(snippet.name)}</h2>
      <div class="row-actions"><button type="button" class="icon-button" data-action="snippet-copy" data-snippet-id="${id}" title="Copy command" aria-label="Copy command">${icon("copy")}</button><button type="button" class="icon-button" data-action="snippet-edit" data-snippet-id="${id}" title="Edit snippet" aria-label="Edit snippet">${icon("edit")}</button><button type="button" class="icon-button" data-action="snippet-delete" data-snippet-id="${id}" title="Delete snippet" aria-label="Delete snippet">${icon("trash")}</button></div>
    </div>
    <p class="utility-muted">${escapeHtml(scopeLabel(snippet))}</p>
    <pre class="snippet-command"><code>${escapeHtml(snippet.command)}</code></pre>
    ${hosts.length ? `<form class="snippet-run" data-form="snippet-run" data-snippet-id="${id}">
        <label class="field"><span>Host</span><select name="host" required><option value="">Choose a host</option>${hosts.map(host => `<option value="${escapeHtml(host.id)}"${host.id === runHost || !runHost && hosts.length === 1 ? " selected" : ""}>${escapeHtml(host.name)}</option>`).join("")}</select></label>
        ${snippet.acceptsPaths ? `<button class="button button-quiet" type="submit" name="effect" value="files">${icon("folder")} Choose paths in Files</button>` :
          `${(snippet.parameters ?? []).map((label, index) => `<label class="field"><span>${escapeHtml(label)}</span><input name="argument" value="${escapeHtml(runValues[index] ?? "")}" maxlength="4096"/></label>`).join("")}
          <div class="row-actions"><button class="button button-primary" type="submit" name="effect" value="run"${running ? " disabled" : ""}>${icon("play")} ${running ? "Running…" : "Run on host"}</button>
          ${canInsert(snippet) ? `<button class="button button-quiet" type="submit" name="effect" value="insert"${running ? " disabled" : ""}>${icon("terminal")} Insert in terminal</button>` : ""}</div>`}
      </form>`
        : '<p class="utility-muted">Save a host to use this snippet over SSH.</p>'}
    ${resultOutput}
  </article>`;
}

export function renderSnippets(): string {
  const snippet = snippets.find(item => item.id === selection);
  return `<section class="workspace-home library-utility" aria-label="Snippets">
    <div class="workspace-home-intro"><h1 tabindex="-1">Snippets</h1><div class="row-actions">
      <button type="button" class="button button-quiet" data-action="snippet-refresh">${icon("refresh")} Refresh</button>
      <button type="button" class="button button-primary" data-action="snippet-new">${icon("plus")} New snippet</button>
    </div></div>
    <div class="snippets-layout">
      <aside class="panel snippets-sidebar"><label class="utility-search">${icon("search")}<input type="search" data-field="snippet-search" value="${escapeHtml(query)}" placeholder="Search snippets" aria-label="Search snippets"/></label>
        <div class="snippet-list" data-snippet-list>${renderList()}</div></aside>
      ${snippet ? renderDetail(snippet) : '<div class="panel snippet-detail"><p class="utility-muted">Select a snippet to review its command and choose where to use it.</p></div>'}
    </div>
  </section>`;
}

export function filterSnippets(value: string): void {
  query = value;
  const list = root.querySelector("[data-snippet-list]");
  if (list) list.innerHTML = renderList();
}

export async function refreshSnippets(): Promise<void> {
  const request = ++listRequest;
  loading = true;
  listError = "";
  filterSnippets(query);
  try {
    const items = await invoke<SavedCommand[]>("get_saved_commands", { library: true });
    if (request !== listRequest) return;
    snippets = items;
    if (!snippets.some(snippet => snippet.id === selection)) {
      selection = snippets[0]?.id ?? null;
      result = undefined;
      runHost = "";
      runValues = [];
    }
  } catch (error) {
    if (request === listRequest) listError = errorText(error);
  } finally {
    if (request === listRequest) {
      loading = false;
      if (snippetsPageIsOpen()) {
        const search = root.querySelector<HTMLInputElement>('[data-field="snippet-search"]');
        const refocus = search && document.activeElement === search;
        render();
        if (refocus) root.querySelector<HTMLInputElement>('[data-field="snippet-search"]')?.focus({ preventScroll: true });
      }
    }
  }
}

export async function snippetsAction(action: string, button: HTMLElement): Promise<void> {
  const snippet = snippets.find(item => item.id === button.dataset.snippetId);
  switch (action) {
    case "snippet-refresh": await refreshSnippets(); break;
    case "snippet-select":
      if (!snippet || snippet.id === selection) break;
      selection = snippet.id;
      result = undefined;
      runHost = "";
      runValues = [];
      render();
      root.querySelector<HTMLElement>('.snippet-item[aria-pressed="true"]')?.focus({ preventScroll: true });
      break;
    case "snippet-new":
    case "snippet-edit":
      state.editingCommand = snippet ?? null;
      state.modal = "command";
      render();
      break;
    case "snippet-copy": if (snippet) await copyText(snippet.command); break;
    case "snippet-delete":
      if (snippet && await confirm(`Delete “${snippet.name}”?`, { title: "Delete snippet", kind: "warning" })) {
        try {
          await invoke("delete_saved_command", { id: snippet.id });
          await refreshSnippets();
        } catch (error) { setError(error); }
      }
      break;
  }
}

export async function saveSnippet(form: HTMLFormElement): Promise<void> {
  if (saving) return;
  saving = true;
  const data = new FormData(form);
  const serverId = String(data.get("serverId") ?? "");
  const button = form.querySelector<HTMLButtonElement>('[type="submit"]');
  if (button) button.disabled = true;
  try {
    const saved = await invoke<SavedCommand>("save_saved_command", { input: {
      id: state.editingCommand?.id, serverId: serverId || undefined,
      name: String(data.get("name") ?? ""), command: String(data.get("command") ?? ""),
      parameters: parameterLabels(String(data.get("parameters") ?? "")), acceptsPaths: data.get("acceptsPaths") === "on",
    } });
    if (!form.isConnected) { if (snippetsPageIsOpen()) await refreshSnippets(); return; }
    state.modal = null;
    state.editingCommand = null;
    selection = saved.id;
    query = "";
    result = undefined;
    runHost = "";
    runValues = [];
    render();
    await refreshSnippets();
  } catch (error) {
    const feedback = form.querySelector<HTMLElement>("[data-snippet-error]");
    if (feedback && form.isConnected) {
      feedback.textContent = errorText(error);
      feedback.hidden = false;
    } else showToast(errorText(error), "info");
  } finally {
    saving = false;
    if (button) button.disabled = false;
  }
}

export async function runSnippet(form: HTMLFormElement, effect: string): Promise<void> {
  if (running) return;
  const snippet = snippets.find(item => item.id === form.dataset.snippetId && item.id === selection);
  if (!snippet) return;
  const data = new FormData(form);
  const serverId = String(data.get("host") ?? "");
  const host = matchingHosts(snippet).find(item => item.id === serverId);
  if (!host) return;
  if (snippet.acceptsPaths) {
    if (effect !== "files") return;
    await selectServer(serverId);
    if (state.activeServerId !== serverId) return;
    await setView("files");
    if (state.activeServerId === serverId && state.activeView === "files") await openFileScript(undefined, snippet.id);
    return;
  }
  if (effect === "insert") {
    if (!canInsert(snippet)) return;
    await selectServer(serverId);
    if (state.activeServerId !== serverId) return;
    if (state.activeView !== "terminal") await setView("terminal");
    const target = state.terminalTabs.find(tab => tab.id === state.activeTerminalTabId);
    if (state.activeServerId !== serverId || target?.serverId !== serverId || target.phase !== "ready" || !target.sessionId || !pasteIntoFocused(snippet.command)) {
      showToast("Focus an authenticated terminal for this host before inserting the snippet.", "info");
    }
    return;
  }
  if (effect !== "run") return;
  const values = data.getAll("argument").map(String);
  runValues = values;
  runHost = serverId;
  result = undefined;
  running = true;
  render();
  try {
    const output = await invokeCommand<CommandResult>("run_saved_script", {
      serverId, commandId: snippet.id, values, paths: [], expectedCommand: snippet.command,
    });
    if (selection === snippet.id) result = output;
  } catch (error) {
    if (!(error instanceof OperationCancelledError) && selection === snippet.id) {
      result = { serverId, serverName: host.name, stdout: "", stderr: "", exitCode: -1, error: errorText(error) };
    }
  } finally {
    running = false;
    if (snippetsPageIsOpen()) render();
  }
}
