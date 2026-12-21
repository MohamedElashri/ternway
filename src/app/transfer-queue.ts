import { invoke } from "@tauri-apps/api/core";
import { invokeTransfer } from "./session";
import { errorText } from "./command-client";
import { root, state } from "./state";
import { render } from "./render";
import { confirm } from "./modals";
import { renderTransferQueue, updateTransferProgress, type TransferJob } from "./transfer-queue-view";
import { syncTransferToast, showToast } from "./toasts";
import { icon } from "../icons";
import type { TransferProgress } from "../types";

let jobs: TransferJob[] = [];
let notice: string | null = null;
let running = false;
let history = false;
let pendingRead = Promise.resolve();

export function refreshTransferQueue(): Promise<void> {
  const read = pendingRead.then(async () => {
    [jobs, notice] = await Promise.all([invoke<TransferJob[]>("list_transfer_jobs"), invoke<string | null>("transfer_queue_notice")]);
    if (state.transfer && jobs.some(job => job.id === state.transfer?.transferId && !["queued", "running"].includes(job.status))) state.transfer = null;
    syncDrawer();
  });
  pendingRead = read.catch(() => undefined);
  return read;
}

export async function openTransferQueue(): Promise<void> {
  state.transferQueueOpen = true;
  history = false;
  if (state.modal === "security") {
    state.modal = null;
    render();
  } else syncDrawer();
  root.querySelector<HTMLButtonElement>('[data-action="close-transfer-queue"]')?.focus({ preventScroll: true });
  await refreshTransferQueue().catch(error => showToast(errorText(error), "info"));
}

export function closeTransferQueue(): void {
  state.transferQueueOpen = false;
  syncDrawer();
  root.querySelector<HTMLButtonElement>('[data-action="toggle-transfer-queue"]')?.focus({ preventScroll: true });
}

export function toggleTransferHistory(): void {
  history = !history;
  syncDrawer();
}

export async function enqueueTransfer(serverId: string, direction: "upload" | "download", localPath: string, remotePath: string): Promise<void> {
  await invoke("enqueue_transfer", { serverId, direction, localPath, remotePath });
  await refreshTransferQueue();
  void runQueue();
}

export async function runQueue(): Promise<void> {
  if (running) return;
  running = true;
  try {
    while (true) {
      await refreshTransferQueue();
      const job = jobs.find(job => job.status === "queued");
      if (!job || jobs.some(item => item.status === "running")) break;
      try {
        await invokeTransfer<TransferProgress>("run_transfer_job", { id: job.id, serverId: job.serverId });
      } catch (error) {
        await refreshTransferQueue();
        if (jobs.some(item => item.status === "running" || item.id === job.id && item.status === "queued")) break;
        if (errorText(error).toLowerCase().includes("cancelled")) break;
      }
    }
  } catch (error) {
    showToast(errorText(error), "info");
  } finally {
    running = false;
    await refreshTransferQueue().catch(error => showToast(errorText(error), "info"));
  }
}

export async function pauseTransfer(id: string): Promise<void> {
  try {
    await invoke("pause_running_transfer", { id });
  } catch (error) {
    showToast(errorText(error), "info");
  }
}

export async function transferAction(id: string, action: string): Promise<void> {
  const job = jobs.find(job => job.id === id);
  if (!job) return;
  if (action === "replace" && !await confirm(`Replace existing remote files for ${job.localPath}?`, { title: "Replace remote files", kind: "warning" })) return;
  if (action === "forget" && !await confirm("Remove this transfer from history? Any partial files will remain on disk.", { title: "Remove transfer from history" })) return;
  try {
    await invoke("transfer_job_action", { id, action });
    await refreshTransferQueue();
    if (action === "retry" || action === "replace") void runQueue();
  } catch (error) {
    showToast(errorText(error), "info");
    await refreshTransferQueue().catch(() => undefined);
  }
}

function pendingCount(): number { return jobs.filter(job => job.status !== "complete").length; }

export function renderTransferBadge(): string {
  const count = pendingCount();
  return `<b class="transfer-badge" data-transfer-badge ${count ? "" : "hidden"} aria-label="${count} pending transfers">${count}</b>`;
}

function drawerContent(): string {
  return renderTransferQueue(jobs, notice, history, id => state.snapshot.servers.find(server => server.id === id)?.name ?? "Saved host");
}

export function renderTransferDrawer(): string {
  return `<aside class="transfer-drawer" id="transfer-drawer" aria-labelledby="transfer-drawer-title" ${state.transferQueueOpen ? "" : "hidden"}>
    <div class="transfer-drawer-head"><h2 id="transfer-drawer-title">Transfers</h2><button type="button" class="icon-button" aria-label="Close transfers" title="Close transfers" data-action="close-transfer-queue">${icon("close")}</button></div>
    <div data-transfer-queue-body>${state.transferQueueOpen ? drawerContent() : ""}</div>
  </aside>`;
}

export function syncDrawerProgress(): void {
  updateTransferProgress(root.querySelector("#transfer-drawer"), state.transfer);
}

function syncDrawer(): void {
  const drawer = root.querySelector<HTMLElement>("#transfer-drawer");
  const button = root.querySelector<HTMLElement>(".workspace-transfers");
  const count = pendingCount();
  const badge = button?.querySelector<HTMLElement>("[data-transfer-badge]");
  if (badge) {
    badge.textContent = String(count);
    badge.hidden = !count;
    badge.setAttribute("aria-label", `${count} pending transfers`);
  }
  if (button) {
    button.setAttribute("aria-label", count ? `Transfers, ${count} pending` : "Transfers");
    button.setAttribute("aria-expanded", String(state.transferQueueOpen));
  }
  if (!drawer) return;
  drawer.hidden = !state.transferQueueOpen;
  root.querySelector(".app-shell")?.classList.toggle("queue-open", state.transferQueueOpen);
  const content = drawer.querySelector<HTMLElement>("[data-transfer-queue-body]")!;
  if (state.transferQueueOpen) {
    const active = root.ownerDocument.activeElement as HTMLElement | null;
    const previous = active && content.contains(active) ? { ...active.dataset } : null;
    const listSelector = `[data-transfer-history="${history}"]`;
    const scrollTop = content.querySelector<HTMLElement>(listSelector)?.scrollTop ?? 0;
    content.innerHTML = drawerContent();
    if (scrollTop) content.querySelector<HTMLElement>(listSelector)!.scrollTop = scrollTop;
    if (previous?.action) {
      const replacement = [...content.querySelectorAll<HTMLElement>("button:not(:disabled)")].find(candidate => Object.entries(previous).every(([key, value]) => candidate.dataset[key] === value));
      (replacement ?? drawer.querySelector<HTMLElement>('[data-action="close-transfer-queue"]'))?.focus({ preventScroll: true });
    }
    syncDrawerProgress();
  } else content.replaceChildren();
  syncTransferToast();
}
