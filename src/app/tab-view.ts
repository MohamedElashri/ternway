import { icon } from "../icons.ts";
import { escapeHtml } from "./format.ts";
import { connectionAccent, connectionAccentValue, renderConnectionLabel } from "./connection-appearance.ts";
import type { ConnectionAppearance } from "../types.ts";

interface TabView {
  id: string;
  label: string;
  appearance?: ConnectionAppearance | null;
  active: boolean;
  focusable?: boolean;
  status?: "online" | "closed" | "saved";
  local?: boolean;
  paneId?: string;
  details?: string;
}

const menuHint = " · Right-click for tab actions";
const renameHint = " · Double-click or F2 to rename";

export type TabKind = "workspace" | "terminal";
export const tabSelector = (kind: TabKind): string => kind === "workspace" ? ".workspace-tab[data-workspace-tab]" : ".term-tab[data-tab-group]";
export const tabId = (tab: HTMLElement, kind: TabKind): string => (kind === "workspace" ? tab.dataset.workspaceTab : tab.dataset.tabGroup)!;

function workspaceTabName(label: string, appearance?: ConnectionAppearance | null): string {
  return appearance?.label ? `${label} · ${appearance.label}` : label;
}

export function renderWorkspaceTab(tab: TabView): string {
  const label = escapeHtml(tab.label), id = escapeHtml(tab.id);
  const name = escapeHtml(workspaceTabName(tab.label, tab.appearance));
  return `<div class="workspace-tab ${tab.local ? "workspace-tab-local" : ""} ${tab.active ? "active" : ""}" data-workspace-tab="${id}"${connectionAccent(tab.appearance)} ${tab.local ? 'data-workspace-fixed data-action="open-local"' : ""} role="tab" tabindex="${tab.active || tab.focusable ? 0 : -1}" aria-selected="${tab.active}" aria-label="${name}" title="${name}${tab.local ? "" : renameHint}${menuHint}"><span class="tab-symbol ${tab.status ?? ""}" aria-hidden="true">${icon(tab.local ? "terminalSmall" : "server")}</span><span class="workspace-tab-copy">${label}</span>${renderConnectionLabel(tab.appearance)}<button type="button" class="workspace-tab-action workspace-tab-close" data-workspace-tab-action data-workspace-close="${id}" tabindex="-1" aria-label="Close ${tab.local ? "local workspace" : `${name} workspace`}" title="Close workspace">${icon("close")}</button></div>`;
}

export function updateWorkspaceTabAppearance(tab: HTMLElement, appearance?: ConnectionAppearance | null): boolean {
  const accent = connectionAccentValue(appearance);
  if ((tab.dataset.connectionAccent ?? "") !== accent) {
    if (accent) tab.dataset.connectionAccent = accent;
    else delete tab.dataset.connectionAccent;
  }
  const badge = tab.querySelector(".connection-label");
  if ((badge?.textContent ?? "") === (appearance?.label ?? "")) return false;
  const label = tab.querySelector(".workspace-tab-copy")!;
  badge?.remove();
  if (appearance?.label) label.insertAdjacentHTML("afterend", renderConnectionLabel(appearance));
  const name = workspaceTabName(label.textContent ?? "", appearance);
  tab.title = name + renameHint + menuHint;
  tab.setAttribute("aria-label", name);
  tab.querySelector(".workspace-tab-close")!.setAttribute("aria-label", `Close ${name} workspace`);
  return true;
}

export function renderTerminalTab(tab: TabView): string {
  const label = escapeHtml(tab.label);
  return `<div class="term-tab ${tab.active ? "active" : ""}" role="tab" tabindex="${tab.active ? 0 : -1}" aria-selected="${tab.active}" aria-label="${label}" data-terminal-tab="${escapeHtml(tab.paneId)}" data-tab-group="${escapeHtml(tab.id)}" title="${label}${renameHint}${menuHint}"><span class="tab-symbol ${tab.status ?? "online"}" aria-hidden="true">${icon("terminal")}</span><span class="term-tab-title">${label}</span>${tab.details ?? ""}<button type="button" class="term-tab-close" data-terminal-close="${escapeHtml(tab.id)}" tabindex="-1" aria-label="Close ${label}" title="Close terminal tab">${icon("close")}</button></div>`;
}

export function updateTerminalTabTitle(tab: HTMLElement, label: string): void {
  const text = tab.querySelector(".term-tab-title")!;
  if (text.textContent === label) return;
  text.textContent = label;
  tab.title = label + renameHint + menuHint;
  tab.setAttribute("aria-label", label);
  tab.querySelector(".term-tab-close")!.setAttribute("aria-label", `Close ${label}`);
}

export interface TabNavigation {
  select(id: string): Promise<unknown> | void;
  close(id: string): Promise<unknown> | void;
  rename(id: string): Promise<unknown> | void;
}

/** Roving focus follows the visible order after drag-reordering. */
export function installTabNavigation(root: HTMLElement, kind: TabKind, actions: TabNavigation): void {
  const selector = tabSelector(kind);
  const id = (tab: HTMLElement) => tabId(tab, kind);
  root.addEventListener("keydown", event => {
    const tab = (event.target as HTMLElement).closest<HTMLElement>(selector);
    if (!tab || (event.target as HTMLElement).closest("button") || event.altKey || event.ctrlKey || event.metaKey) return;
    const tabs = [...(tab.closest("[role=tablist]") ?? root).querySelectorAll<HTMLElement>(selector)];
    let next: HTMLElement | undefined;
    if (event.key === "ArrowRight") next = tabs[(tabs.indexOf(tab) + 1) % tabs.length];
    else if (event.key === "ArrowLeft") next = tabs[(tabs.indexOf(tab) - 1 + tabs.length) % tabs.length];
    else if (event.key === "Home") next = tabs[0];
    else if (event.key === "End") next = tabs.at(-1);
    else if (event.key === "Delete") { event.preventDefault(); event.stopImmediatePropagation(); void actions.close(id(tab)); return; }
    else if (event.key === "F2" && !tab.hasAttribute("data-workspace-fixed")) { event.preventDefault(); event.stopImmediatePropagation(); void actions.rename(id(tab)); return; }
    else if (event.key === "Enter" || event.key === " ") next = tab;
    if (!next) return;
    event.preventDefault(); event.stopImmediatePropagation();
    const targetId = id(next);
    void Promise.resolve(actions.select(targetId)).then(() => [...root.querySelectorAll<HTMLElement>(selector)].find(element => id(element) === targetId)?.focus({ preventScroll: true }));
  }, true);
  if (kind === "workspace") {
    root.addEventListener("dblclick", event => {
      const tab = (event.target as HTMLElement).closest<HTMLElement>(selector);
      if (tab && !tab.hasAttribute("data-workspace-fixed") && !(event.target as HTMLElement).closest("button")) void actions.rename(id(tab));
    });
    root.addEventListener("auxclick", event => {
      const tab = (event.target as HTMLElement).closest<HTMLElement>(selector);
      if (tab && event.button === 1) { event.preventDefault(); void actions.close(id(tab)); }
    });
  }
}

export function tabFocusKey(element: Element | null): { kind: TabKind; id?: string } | undefined {
  const strip = element?.closest(".workspace-tabbar, .tab-strip");
  if (!strip) return;
  const kind = strip.classList.contains("workspace-tabbar") ? "workspace" : "terminal";
  const tab = element?.closest<HTMLElement>(tabSelector(kind));
  if (tab) return { kind, id: tabId(tab, kind) };
  if (element?.hasAttribute("data-tab-actions")) return { kind };
}

export function restoreTabFocus(root: HTMLElement, focus: ReturnType<typeof tabFocusKey>): void {
  if (!focus) return;
  const { kind, id } = focus;
  const tabs = [...root.querySelectorAll<HTMLElement>(tabSelector(kind))];
  const next = id ? tabs.find(tab => tabId(tab, kind) === id) ?? tabs.find(tab => tab.getAttribute("aria-selected") === "true")
    : root.querySelector<HTMLElement>(`[data-tab-actions="${kind}"]`);
  const fallback = kind === "workspace" ? ".workspace-launcher" : ".tab-strip [data-action=new-terminal]";
  (next ?? root.querySelector<HTMLElement>(fallback))?.focus({ preventScroll: true });
}

/** A regular mouse wheel can reach offscreen tabs when the strip overflows. */
export function installTabScrolling(root: HTMLElement): void {
  root.addEventListener("wheel", event => {
    const list = (event.target as Element).closest<HTMLElement>("[data-tab-scroll]");
    if (!list || event.ctrlKey || event.shiftKey || event.deltaX || !event.deltaY || list.scrollWidth <= list.clientWidth) return;
    event.preventDefault();
    list.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? list.clientWidth : 1);
  }, { passive: false });
}
