import { escapeHtml } from "./format";
import { state } from "./state";
import type { CommandResult } from "../types";

export function renderCommandResults(results: readonly CommandResult[] = state.commandResults): string {
  if (!results.length) return "";
  return `<div class="command-results" data-command-results><div class="panel-kicker">Latest output</div>${results.map((result) => `<details open><summary><strong>${escapeHtml(result.serverName)}</strong><span class="state-label ${result.exitCode === 0 ? "good" : "bad"}">${result.error ? "failed" : `exit ${result.exitCode}`}</span></summary><pre>${escapeHtml(result.error || [result.stdout, result.stderr].filter(Boolean).join("\n") || "Command completed without output.")}</pre></details>`).join("")}</div>`;
}
