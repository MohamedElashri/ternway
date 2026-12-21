import { icon } from "../icons";
import { isParameterizedScript } from "./saved-scripts";
// Command palette (Ghostty's toggle_command_palette, iTerm2's Open Quickly): fuzzy search over
// terminal actions, open panes in every workspace, saved servers and app actions. It is an overlay
// outside `root`, so re-renders never touch it.
import { invoke } from "@tauri-apps/api/core";
import { runAction } from "./events";
import { escapeHtml } from "./format";
import { fuzzyFilter } from "./fuzzy";
import { composingText, shortcutLabel, type KeyAction } from "./keybindings";
import { leaves } from "./panes";
import { parseSshDestination, quickConnect } from "./session-tools";
import { dockShown, LOCAL_WORKSPACE_ID, platform, state } from "./state";
import { focusedSurface, focusPane, groupTitle, openNewTerminal, pasteIntoFocused, runTerminalAction } from "./terminal";
import { showToast } from "./toasts";
import type { SavedCommand } from "../types";
import type { TerminalGroup } from "./types";
import { dockFiles, filesUnavailableReason, selectLocalWorkspace, selectServer, selectWorkspaceTab, setView, showFullWorkspaceView } from "./workspace";

export interface PaletteItem {
  title: string;
  detail?: string;
  shortcut?: string;
  kind: "Action" | "Tab" | "Pane" | "Server" | "Snippet" | "App" | "Clipboard" | "Word";
  run: () => unknown;
}

const PALETTE_PLACEHOLDER = "Search commands, sessions or hosts";

const MAX_RESULTS = 60;

const TERMINAL_ACTIONS: [string, KeyAction][] = [
  ["New tab", "new_tab"], ["Split right", "new_split:right"], ["Split down", "new_split:down"],
  ["Close pane", "close_surface"], ["Zoom pane", "toggle_split_zoom"], ["Find in scrollback", "start_search"],
  ["Next tab", "next_tab"], ["Previous tab", "previous_tab"],
  ["Copy", "copy_to_clipboard"], ["Paste", "paste_from_clipboard"], ["Select all", "select_all"], ["Clear screen", "clear_screen"],
  ["Increase font size", "increase_font_size:1"], ["Decrease font size", "decrease_font_size:1"], ["Reset font size", "reset_font_size"],
  ["Jump to previous prompt", "jump_to_prompt:-1"], ["Jump to next prompt", "jump_to_prompt:1"],
  ["Copy last command output", "copy_last_output"], ["Broadcast input to all panes", "toggle_broadcast"],
  ["Paste from history", "paste_history"], ["Complete word from output", "autocomplete"],
  ["Toggle quick terminal", "toggle_quick_terminal"],
  ["Rename tab", "rename_tab"], ["Move tab left", "move_tab:-1"], ["Move tab right", "move_tab:1"],
  ["Terminals beside this view", "toggle_terminal_dock"],
  ["Reload config", "reload_config"],
];

const paletteIcons: Record<PaletteItem["kind"], string> = {
  Action: "terminalSmall", Tab: "layout", Pane: "terminalSmall", Server: "server", Snippet: "file", App: "home", Clipboard: "copy", Word: "terminal",
};
const backdrop = document.createElement("div");
backdrop.className = "palette-backdrop";
backdrop.hidden = true;
backdrop.innerHTML = `<div class="palette" role="dialog" aria-label="Command palette"><div class="palette-search">${icon("search")}<input type="text" aria-label="Search commands, sessions or hosts" spellcheck="false" autocomplete="off" role="combobox" aria-controls="palette-results" aria-expanded="true"><kbd>Esc</kbd></div><ul id="palette-results" role="listbox" aria-label="Results"></ul><div class="palette-footer"><span><kbd>↑</kbd> <kbd>↓</kbd> Navigate</span><span><kbd>↵</kbd> Open</span></div></div>`;
document.body.append(backdrop);
const input = backdrop.querySelector("input")!;
const list = backdrop.querySelector("ul")!;

let items: PaletteItem[] = [];
let results: PaletteItem[] = [];
let selected = 0;
let returnFocus: HTMLElement | null = null;
let commandPalette = false;

function workspaceName(group: TerminalGroup): string {
  if (group.workspaceTabId === LOCAL_WORKSPACE_ID) return "Local";
  const tab = state.openServerTabs.find((item) => item.id === group.workspaceTabId);
  const server = state.snapshot.servers.find((item) => item.id === tab?.serverId);
  return tab?.label || server?.name || "Server";
}

async function goToPane(workspaceId: string, paneId: string): Promise<void> {
  await selectWorkspaceTab(workspaceId, false);
  if (state.activeWorkspaceTabId !== workspaceId) return;
  if (state.activeView !== "terminal" && !dockShown()) await setView("terminal", false);
  if (state.activeWorkspaceTabId === workspaceId) focusPane(paneId);
}

function sessionItems(): PaletteItem[] {
  const panesById = new Map(state.terminalTabs.map(pane => [pane.id, pane]));
  const serversById = new Map(state.snapshot.servers.map(server => [server.id, server]));
  return state.terminalGroups.flatMap(group => {
    const panes = leaves(group.root);
    const split = panes.length > 1;
    const tab = `${workspaceName(group)} › ${groupTitle(group)}`;
    return panes.flatMap((id, index): PaletteItem[] => {
      const pane = panesById.get(id);
      if (!pane) return [];
      const server = serversById.get(pane.serverId);
      const detail = [
        pane.paneTitle ?? pane.title, server && `${server.username}@${server.host}`, pane.profile, pane.cwd,
      ].filter(Boolean).join(" · ");
      return [{ title: split ? `${tab} › Pane ${index + 1}` : tab, detail,
        kind: split ? "Pane" : "Tab", run: () => goToPane(group.workspaceTabId, id) }];
    });
  });
}

function buildItems(): PaletteItem[] {
  const mac = platform === "macos";
  const actions: PaletteItem[] = TERMINAL_ACTIONS.map(([title, action]) => ({
    title, kind: "Action", shortcut: shortcutLabel(state.keybindings, action, mac), run: () => runTerminalAction(action),
  }));
  const profiles: PaletteItem[] = [...state.terminalConfig.profiles.keys()].map((name) => ({
    title: `New tab: ${name}`, detail: "profile", kind: "Action", run: async () => { await selectLocalWorkspace(); await openNewTerminal(undefined, undefined, name); },
  }));
  const servers: PaletteItem[] = state.snapshot.servers.map(server => ({
    title: `Open ${server.name}`, detail: `${server.username}@${server.host}`, kind: "Server", run: () => selectServer(server.id),
  }));
  const app: PaletteItem[] = [
    { title: "Manage connection library and backups", kind: "App", run: () => runAction("library-tools") },
    { title: "Transfer queue", kind: "App", run: () => runAction("transfer-queue") },
    { title: "Saved workspaces", kind: "App", run: () => runAction("workspace-library") },
    { title: "Restart Ternway", kind: "App", run: () => runAction("restart-app") },
    { title: "New window", kind: "App", run: () => runAction("new-workspace-window") },
    { title: "Save workspace layout", kind: "App", run: () => runAction("save-workspace-layout") },
    { title: "Local shells", kind: "App", run: () => selectLocalWorkspace() },
    { title: "Open config file", kind: "App", run: () => invoke("open_config_file") },
    { title: "Workspace home", kind: "App", run: () => runAction("workspace-home") },
    { title: "Snippets", kind: "App", run: () => runAction("open-snippets") },
    { title: "Server monitor", kind: "App", run: () => runAction("open-server-monitor") },
    { title: "Quick connect", detail: "Type ssh user@host:port to connect directly", kind: "App", run: () => runAction("quick-connect") },
    { title: "Settings", kind: "App", run: () => runAction("credential-settings") },
    { title: "Check for updates", kind: "App", run: () => runAction("check-updates") },
    { title: "New connection", kind: "App", run: () => runAction("add-server") },
    { title: state.darkMode ? "Switch to light appearance" : "Switch to dark appearance", kind: "App", run: () => runAction("theme") },
  ];
  if (state.activeServerId) {
    app.push({ title: "Show Terminal", kind: "App", run: () => showFullWorkspaceView("terminal") });
    if (!filesUnavailableReason()) app.push(
      { title: "Show Files", kind: "App", run: () => showFullWorkspaceView("files") },
      { title: "Dock Files", kind: "App", run: () => dockFiles() },
    );
  }
  return [...actions, ...profiles, ...sessionItems(), ...servers, ...app];
}

function renderResults(): void {
  const destination = commandPalette ? input.value.trimStart().match(/^ssh\s+(.*)$/i)?.[1].trim() : undefined;
  const connecting = destination !== undefined;
  if (connecting) {
    const query = input.value.trim().toLowerCase();
    results = items.filter(item => item.title.toLowerCase() === query);
    if (parseSshDestination(destination)) {
      results.push({ title: `Connect to ${destination}`, kind: "Server", run: () => quickConnect(destination) });
    }
  } else {
    results = fuzzyFilter(input.value, items, (item) => `${item.title} ${item.detail ?? ""}`).slice(0, MAX_RESULTS);
  }
  selected = Math.min(selected, Math.max(0, results.length - 1));
  list.innerHTML = results.length
    ? results.map((item, index) => `<li role="option" id="palette-option-${index}" data-index="${index}" aria-selected="${index === selected}" class="${index === selected ? "selected" : ""}"><span class="palette-result-icon">${icon(paletteIcons[item.kind])}</span><span class="palette-result-copy"><span class="palette-title">${escapeHtml(item.title)}</span>${item.detail ? `<span class="palette-detail">${escapeHtml(item.detail)}</span>` : ""}</span><span class="palette-kind">${item.kind}</span>${item.shortcut ? `<kbd>${escapeHtml(item.shortcut)}</kbd>` : ""}</li>`).join("")
    : `<li class="palette-empty">${connecting ? "Enter ssh user@host or ssh user@host:port." : "No matches"}</li>`;
  if (results.length) input.setAttribute("aria-activedescendant", `palette-option-${selected}`);
  else input.removeAttribute("aria-activedescendant");
  list.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
}

export function isPaletteOpen(): boolean { return !backdrop.hidden; }

export function openPalette(): void {
  commandPalette = true;
  items = buildItems();
  input.placeholder = PALETTE_PLACEHOLDER;
  input.value = "";
  selected = 0;
  if (backdrop.hidden) returnFocus = document.activeElement as HTMLElement | null;
  backdrop.hidden = false;
  renderResults();
  input.focus();
  void loadSnippets(items);
}

/** The palette overlay as a picker over other items (paste history, completions). */
export function openPicker(placeholder: string, pickerItems: PaletteItem[]): void {
  commandPalette = false;
  items = pickerItems;
  input.placeholder = placeholder;
  input.value = "";
  selected = 0;
  if (backdrop.hidden) returnFocus = document.activeElement as HTMLElement | null;
  backdrop.hidden = false;
  renderResults();
  input.focus();
}

/** Saved commands (global, plus the active server's) are typed into the focused pane. */
async function loadSnippets(initialItems: PaletteItem[]): Promise<void> {
  const snippets = await invoke<SavedCommand[]>("get_saved_commands", { serverId: state.activeServerId }).catch(() => []);
  if (backdrop.hidden || items !== initialItems || !snippets.length) return;
  items = [...items, ...snippets.filter(snippet => !isParameterizedScript(snippet)).map((snippet): PaletteItem => ({
    title: snippet.name, detail: snippet.command, kind: "Snippet",
    run: () => { if (!pasteIntoFocused(snippet.command)) showToast("Open a terminal to insert the saved command.", "info"); },
  }))];
  renderResults();
}

export function closePalette(refocus = true): void {
  if (backdrop.hidden) return;
  backdrop.hidden = true;
  if (refocus) {
    if (returnFocus?.isConnected && returnFocus.getClientRects().length) returnFocus.focus();
    else if (state.activeWorkspaceTabId && focusedSurface()) focusedSurface()?.focus();
    else document.querySelector<HTMLElement>('[data-action="command-search"]')?.focus();
  }
  returnFocus = null;
}

export function togglePalette(): void {
  if (isPaletteOpen()) closePalette(); else openPalette();
}

async function runSelected(index = selected): Promise<void> {
  const item = results[index];
  if (!item) return;
  // Return focus to the terminal first, so terminal actions act on the focused pane.
  closePalette();
  await item.run();
}

input.addEventListener("input", () => { selected = 0; renderResults(); });
input.addEventListener("keydown", (event) => {
  if (composingText(event)) return;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    selected = (selected + step + results.length) % Math.max(1, results.length);
    renderResults();
  } else if (event.key === "Enter") {
    event.preventDefault();
    void runSelected();
  } else if (event.key === "Escape") {
    event.preventDefault();
    closePalette();
  }
});
list.addEventListener("click", (event) => {
  const option = (event.target as HTMLElement).closest<HTMLElement>("li[data-index]");
  if (option) void runSelected(Number(option.dataset.index));
});
backdrop.addEventListener("mousedown", (event) => { if (event.target === backdrop) closePalette(); });
