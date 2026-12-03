import { icon } from "../icons.ts";
import { escapeHtml } from "./format.ts";
import { tabsToClose, type TabCloseScope } from "./tab-order.ts";
import { tabId, tabSelector, type TabKind, type TabNavigation } from "./tab-view.ts";
import { workspaceMenuItem, type OpenContextMenu } from "./workspace-menu.ts";

const CLOSE_ACTIONS: readonly [TabCloseScope, string, string][] = [
  ["one", "Close tab", "close"],
  ["others", "Close other tabs", "copy"],
  ["right", "Close tabs to the right", "chevron"],
  ["left", "Close tabs to the left", "back"],
  ["all", "Close all tabs", "trash"],
];

const tabList = { workspace: ".workspace-tabs", terminal: ".terminal-tab-list" };
const tabsFor = (root: HTMLElement, kind: TabKind) => [...root.querySelectorAll<HTMLElement>(`${tabList[kind]} ${tabSelector(kind)}`)];
const tabName = (tab: HTMLElement) => tab.getAttribute("aria-label") ?? "";

export function renderTabActions(kind: TabKind, hasTabs: boolean): string {
  if (!hasTabs) return "";
  const label = kind === "workspace" ? "Workspace tab actions" : "Terminal tab actions";
  return `<button type="button" class="tab-actions-trigger" data-workspace-menu data-tab-actions="${kind}" aria-haspopup="menu" aria-expanded="false" aria-label="${label}" title="${label}">${icon("down")}</button>`;
}

function renderTabActionsMenu(kind: TabKind, tabs: HTMLElement[], target: HTMLElement, includeSwitcher = false): string {
  const id = tabId(target, kind);
  const order = tabs.map(tab => tabId(tab, kind));
  const attrs = (command: string, targetId = id) => `role="menuitem" tabindex="-1" data-tab-command="${command}" data-tab-kind="${kind}" data-tab-id="${escapeHtml(targetId)}"`;
  const rename = target.hasAttribute("data-workspace-fixed") ? ""
    : workspaceMenuItem("Rename tab…", "edit", attrs("rename"));
  const closes = CLOSE_ACTIONS.map(([scope, label, glyph]) => {
    const disabled = !tabsToClose(order, id, scope).length;
    return workspaceMenuItem(label, glyph, `${attrs(scope)}${disabled ? ' aria-disabled="true"' : ""}`);
  }).join("");
  const switcher = includeSwitcher && tabs.length > 1
    ? `<div class="workspace-menu-divider" role="separator"></div><span class="workspace-menu-label">Switch to tab</span>${tabs.map(tab => {
      const current = tab.getAttribute("aria-selected") === "true";
      return workspaceMenuItem(tabName(tab), current ? "check" : kind === "workspace" && !tab.hasAttribute("data-workspace-fixed") ? "server" : "terminal",
        `${attrs("select", tabId(tab, kind))}${current ? ' aria-current="true"' : ""}`);
    }).join("")}`
    : "";
  return `<div class="workspace-menu-label tab-menu-title">${escapeHtml(tabName(target))}</div>${rename}${closes}${switcher}`;
}

export function itemsForTabActions(root: HTMLElement, button: HTMLButtonElement): string | undefined {
  const kind = button.dataset.tabActions;
  if (kind !== "workspace" && kind !== "terminal") return;
  const tabs = tabsFor(root, kind);
  const target = tabs.find(tab => tab.getAttribute("aria-selected") === "true") ?? tabs[0];
  if (target) return renderTabActionsMenu(kind, tabs, target, true);
}

type TabMenuActions = Pick<TabNavigation, "select" | "rename"> & {
  close: (ids: readonly string[], title?: string) => Promise<void>;
};

export function installTabMenus(root: HTMLElement, open: OpenContextMenu, actions: Record<TabKind, TabMenuActions>): void {
  function show(target: Element, position?: { x: number; y: number }): boolean {
    const tab = target.closest<HTMLElement>(`${tabSelector("workspace")}, ${tabSelector("terminal")}`);
    if (!tab || root.querySelector("[data-backdrop], [data-app-dialog]")) return false;
    const kind = tab.dataset.workspaceTab ? "workspace" : "terminal";
    const tabs = tabsFor(root, kind);
    if (!tabs.includes(tab)) return false;
    open(tab, renderTabActionsMenu(kind, tabs, tab), `Actions for ${tabName(tab)}`, position);
    return true;
  }
  root.addEventListener("contextmenu", event => {
    if (show(event.target as Element, event.button === 2 ? { x: event.clientX, y: event.clientY } : undefined)) event.preventDefault();
  });
  root.addEventListener("keydown", event => {
    if (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return;
    if (show(event.target as Element)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
  root.addEventListener("click", event => {
    const item = (event.target as Element).closest<HTMLElement>("[data-tab-command]");
    const { tabKind, tabCommand, tabId: id } = item?.dataset ?? {};
    if (!id || (tabKind !== "workspace" && tabKind !== "terminal")) return;
    const tabs = tabsFor(root, tabKind);
    const target = tabs.find(tab => tabId(tab, tabKind) === id);
    if (!target) return;
    const action = actions[tabKind];
    if (tabCommand === "rename") void action.rename(id);
    else if (tabCommand === "select") void Promise.resolve(action.select(id)).then(() => {
      tabsFor(root, tabKind).find(tab => tabId(tab, tabKind) === id)?.focus({ preventScroll: true });
    });
    else {
      const close = CLOSE_ACTIONS.find(([scope]) => scope === tabCommand);
      if (close) void action.close(tabsToClose(tabs.map(tab => tabId(tab, tabKind)), id, close[0]), close[0] === "one" ? undefined : close[1]);
    }
  });
}
