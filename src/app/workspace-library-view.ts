import { escapeHtml } from "./format.ts";
import { parseSavedLayout } from "./saved-layout.ts";
import type { PaneNode } from "./panes";
import { icon } from "../icons.ts";
import type { ServerProfile } from "../types";

export interface SavedWorkspace { version: number; id: string; name: string; layout: unknown }

export function renderWorkspaceCards(entries: readonly SavedWorkspace[], hosts: readonly Pick<ServerProfile, "id" | "name">[]): string {
  const names = new Map(hosts.map(host => [host.id, host.name]));
  return entries.map(entry => {
    try {
      const saved = parseSavedLayout(entry.layout);
      const represented = new Set(saved.workspaces?.map(workspace => workspace.serverId));
      let panes = 0;
      for (const group of saved.groups) {
        const layoutPanes = Object.values(group.panes);
        panes += layoutPanes.length;
        for (const pane of layoutPanes) {
          if (pane.serverId) represented.add(pane.serverId);
        }
      }
      const labels = [...represented].flatMap(id => names.has(id) ? [names.get(id)!] : []);
      return `<button type="button" class="hosts-workspace-card" data-action="open-saved-workspace" data-workspace-id="${escapeHtml(entry.id)}" title="Open in a new window"><span class="hosts-workspace-icon">${icon("layout")}</span><span class="hosts-workspace-copy"><strong>${escapeHtml(entry.name)}</strong><small>${panes} ${panes === 1 ? "pane" : "panes"}</small>${labels.length ? `<span class="hosts-workspace-labels">${labels.slice(0, 3).map(name => `<code title="${escapeHtml(name)}">${escapeHtml(name)}</code>`).join("")}${labels.length > 3 ? `<code>+${labels.length - 3}</code>` : ""}</span>` : ""}</span></button>`;
    } catch { return ""; }
  }).join("");
}

function miniature(node: PaneNode): string {
  if (node.kind === "leaf") return '<span class="workspace-preview-pane"></span>';
  const columns = node.direction === "right";
  return `<span class="workspace-preview-split" style="${columns ? "grid-template-columns" : "grid-template-rows"}:${node.ratio}fr ${1-node.ratio}fr">${miniature(node.first)}${miniature(node.second)}</span>`;
}
export function renderWorkspaceRows(entries: SavedWorkspace[]): string {
  return entries.map(entry => {
    try {
      const saved = parseSavedLayout(entry.layout);
      const local = saved.groups.filter(group => group.workspace === "local").length;
      const remote = saved.groups.length-local;
      return `<article class="saved-workspace"><div class="workspace-preview" aria-hidden="true">${saved.groups[0] ? miniature(saved.groups[0].root) : '<span class="workspace-preview-pane"></span>'}</div><div class="saved-workspace-copy"><strong>${escapeHtml(entry.name)}</strong><p>${local} local ${local === 1 ? "tab" : "tabs"}, ${remote} remote ${remote === 1 ? "tab" : "tabs"}</p></div><div class="saved-workspace-actions"><button class="button button-quiet" data-action="open-saved-workspace" data-workspace-id="${escapeHtml(entry.id)}">Open in new window</button><button class="button button-quiet" data-action="save-workspace-launch" data-workspace-id="${escapeHtml(entry.id)}" data-launch-name="${escapeHtml(entry.name)}">Desktop shortcut…</button><button class="icon-button" data-action="delete-saved-workspace" data-workspace-id="${escapeHtml(entry.id)}" aria-label="Delete ${escapeHtml(entry.name)}">×</button></div></article>`;
    } catch {
      return `<article class="saved-workspace"><div class="saved-workspace-copy"><strong>${escapeHtml(entry.name)}</strong><p>This layout cannot be opened by this version.</p></div></article>`;
    }
  }).join("") || '<div class="workspace-library-empty"><strong>Keep a layout for each project.</strong><p>Save this window’s connections and split panes, then reopen them when you need them.</p></div>';
}
