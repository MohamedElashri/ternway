import { icon } from "../icons.ts";
import { escapeHtml, formatBytes } from "./format.ts";
import type { TransferProgress } from "../types.ts";

export interface TransferJob {
  id: string;
  serverId: string;
  direction: string;
  localPath: string;
  remotePath: string;
  overwrite: boolean;
  status: string;
  error?: string;
}

const statusLabels: Record<string, string> = {
  queued: "Queued", running: "Starting…", paused: "Paused", failed: "Failed",
  complete: "Complete", invalidated: "Connection changed",
};
const transferButton = (label: string, action: string, disabled = false) =>
  `<button type="button" class="button button-quiet small-button" data-action="${action}" ${disabled ? "disabled" : ""}>${label}</button>`;

export function renderTransferQueue(jobs: TransferJob[], notice?: string | null, history?: boolean, serverName: (id: string) => string = id => id): string {
  const shown = history === undefined ? jobs : jobs.filter(job => (job.status === "complete") === history);
  return `<div class="transfer-queue-actions" role="group" aria-label="Transfer queue actions">
    ${history === undefined ? "" : transferButton(history ? "Pending transfers" : "View history", "transfer-queue-history")}
    ${history ? "" : transferButton("Run queued jobs", "run-transfer-queue", !jobs.some(job => job.status === "queued") || jobs.some(job => job.status === "running"))}
    ${transferButton("Refresh", "refresh-transfer-queue")}
  </div><div class="transfer-queue-jobs" data-transfer-history="${Boolean(history)}">
    ${notice ? `<p class="transfer-queue-notice" role="status">${escapeHtml(notice)}</p>` : ""}
    ${shown.map(job => renderJob(job, serverName(job.serverId))).join("") || `<p class="transfer-queue-notice">${history ? "No completed transfers." : "No pending transfers."}</p>`}
    ${history ? '<p class="transfer-queue-notice">Removing a transfer from history keeps any partial files.</p>' : ""}
  </div>`;
}

function renderJob(job: TransferJob, server: string): string {
  const id = escapeHtml(job.id);
  const upload = job.direction === "upload";
  const direction = upload ? "Upload to" : "Download from";
  const source = upload ? job.localPath : job.remotePath;
  const destination = upload ? job.remotePath : job.localPath;
  const name = source.replace(/\/+$/, "").split("/").at(-1) || source;
  const action = (label: string, type: string) => `<button type="button" class="text-button" data-action="queue-job" data-job-id="${id}" data-job-action="${type}">${label}</button>`;
  const running = job.status === "running";
  return `<article class="transfer-job" data-transfer-job="${id}">
    <span class="transfer-job-icon">${icon(upload ? "upload" : "download")}</span>
    <div class="transfer-job-info"><strong>${escapeHtml(name)}</strong>
      <span class="transfer-job-path">${direction} ${escapeHtml(server)} · ${escapeHtml(destination)}</span>
      <span class="transfer-job-path">From ${escapeHtml(source)}</span>
      <span class="transfer-job-status" data-job-status>${escapeHtml(statusLabels[job.status] ?? job.status)}</span>
      ${running ? '<progress data-job-progress max="100" aria-label="Transfer progress" hidden></progress>' : ""}
      ${job.error && job.status !== "paused" ? `<span class="transfer-job-error">${escapeHtml(job.error)}</span>` : ""}
      ${running ? "" : `<div class="transfer-job-actions">
        ${["complete", "invalidated"].includes(job.status) ? "" : job.status === "queued" ? action("Pause", "pause") : action(job.status === "paused" ? "Resume" : "Retry", "retry")}
        ${upload && job.status === "failed" ? action("Replace and retry…", "replace") : ""}
        ${action("Remove from history", "forget")}
      </div>`}
    </div>
    ${running ? `<button type="button" class="icon-button" data-action="cancel-transfer" data-transfer-id="${id}" aria-label="Pause transfer" title="Pause transfer">${icon("pause")}</button>` : ""}
  </article>`;
}

export function updateTransferProgress(drawer: HTMLElement | null, transfer: TransferProgress | null): void {
  if (!drawer || !transfer || transfer.done) return;
  const row = Array.from(drawer.querySelectorAll<HTMLElement>("[data-transfer-job]")).find(item => item.dataset.transferJob === transfer.transferId);
  const status = row?.querySelector<HTMLElement>("[data-job-status]");
  const progress = row?.querySelector<HTMLProgressElement>("[data-job-progress]");
  if (!status || !progress) return;
  const label = transfer.direction === "upload" ? "Uploading" : "Downloading";
  const detail = transfer.totalBytes ? `${formatBytes(transfer.completedBytes)} of ${formatBytes(transfer.totalBytes)}` :
    transfer.totalFiles ? `${transfer.completedFiles} of ${transfer.totalFiles} files` : "";
  status.textContent = detail ? `${label} · ${detail}` : `${label}…`;
  progress.hidden = false;
  if (transfer.totalBytes) progress.value = Math.max(0, Math.min(100, transfer.completedBytes / transfer.totalBytes * 100));
  else progress.removeAttribute("value");
}
