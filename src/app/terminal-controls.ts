import { icon } from "../icons.ts";
import { renderReconnectAction } from "./terminal-reconnect.ts";
import type { TerminalTab } from "../types.ts";
import { phaseLabels } from "./connection-lifecycle.ts";
import { escapeHtml } from "./format.ts";
import { workspaceMenu, workspaceMenuItem } from "./workspace-menu.ts";

/** Session actions stay alongside the shell tabs in the workspace and the dock. */
export function renderTerminalControls(current?: TerminalTab, remote = true): string {
  if (!current) return "";
  const phase = current.phase ?? (current.closed ? "disconnected" : current.connecting ? "launching" : "ready");
  const status = phaseLabels[phase];
  const recovery = !current.toolSession && (remote || phase === "dormant") ? renderReconnectAction(current) : "";
  const options = workspaceMenu("Terminal actions", "more",
    workspaceMenuItem("Split down", "split", 'data-action="split-terminal-down"') +
    (remote ? workspaceMenuItem("tmux sessions…", "terminalSmall", 'data-action="tmux-sessions"') +
      workspaceMenuItem("Open in Mosh", "terminalSmall", 'data-action="open-mosh"') +
      workspaceMenuItem("Open X11 shell", "terminalSmall", 'data-action="open-x11"') +
      workspaceMenuItem("Open in Eternal Terminal", "terminalSmall", 'data-action="eternal-terminal"') : "") +
    workspaceMenuItem("Copy last command output", "copy", 'data-action="copy-terminal-output"') +
    workspaceMenuItem("Clear terminal", "terminal", 'data-action="clear-terminal"') +
    workspaceMenuItem(current.tmuxSession ? "Detach from tmux" : "Close pane", "close", 'data-action="close-terminal-pane"'), "", "term-tab-new");
  return `<div class="terminal-session-controls" role="group" aria-label="Terminal session controls">
    ${remote ? `<span class="terminal-session-status${phase === "ready" ? " status-connected" : ""}" role="status" title="${escapeHtml(status)}">${escapeHtml(status)}</span>` : ""}
    ${recovery}
    <button type="button" class="term-tab-new" data-action="find-terminal" aria-label="Find in terminal" title="Find in terminal">${icon("search")}</button>
    <button type="button" class="term-tab-new" data-action="split-terminal-right" aria-label="Split right" title="Split right">${icon("split")}</button>
    ${options}
  </div>`;
}
