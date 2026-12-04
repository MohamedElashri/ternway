import { openUrl } from "@tauri-apps/plugin-opener";
import type { ServiceShortcut, ServiceShortcutEntry } from "../../types";
import { errorText, OperationCancelledError } from "../command-client";
import { openDesktopScreen } from "../desktop-screen";
import { confirm } from "../modals";
import { render } from "../render";
import { cancelCurrentOperation, invokeCommand } from "../session";
import { desktopProtocol, endpointForService, type ShortcutDialog } from "../service-shortcuts-view";
import { state } from "../state";

async function load(dialog: ShortcutDialog): Promise<void> {
  try {
    dialog.items = await invokeCommand<ServiceShortcutEntry[]>("get_service_shortcuts", { serverId: dialog.serverId });
  } catch (error) {
    dialog.error = errorText(error);
  }
  if (state.shortcutDialog === dialog && state.modal === "service-shortcuts") render();
}

export function showServiceShortcuts(serverId: string): void {
  if (!state.snapshot.servers.some(server => server.id === serverId)) return;
  const dialog: ShortcutDialog = { serverId };
  state.shortcutDialog = dialog;
  state.modal = "service-shortcuts";
  render();
  void load(dialog);
}

export function newServiceShortcut(address?: string, name?: string): void {
  const endpoint = address ? endpointForService(address) : undefined;
  if (address && !endpoint) return;
  if (state.modal !== "service-shortcuts") {
    if (!state.activeServerId) return;
    showServiceShortcuts(state.activeServerId);
  }
  const dialog = state.shortcutDialog;
  if (!dialog || dialog.busy) return;
  dialog.error = undefined;
  dialog.draft = {
    name: name ?? (endpoint ? `Port ${endpoint.port}` : ""),
    targetHost: endpoint?.host ?? "127.0.0.1",
    targetPort: endpoint ? String(endpoint.port) : "",
    scheme: endpoint?.port === 443 ? "https" : "http",
    path: "/",
  };
  render();
}

export function editServiceShortcut(id: string): void {
  const dialog = state.shortcutDialog;
  const entry = dialog?.items?.find(item => item.id === id);
  if (!dialog || !entry || dialog.busy) return;
  const { name, targetHost, targetPort, scheme, path } = entry;
  dialog.error = undefined;
  dialog.draft = { id, name, targetHost, targetPort: String(targetPort), scheme, path };
  render();
}

export function backToServiceShortcuts(): void {
  const dialog = state.shortcutDialog;
  if (!dialog || dialog.busy) return;
  dialog.error = undefined;
  dialog.draft = undefined;
  render();
}

export function preserveServiceShortcutDraft(input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): void {
  const draft = state.shortcutDialog?.draft;
  if (!draft || input.form?.dataset.form !== "service-shortcut") return;
  switch (input.name) {
    case "name": draft.name = input.value; break;
    case "targetHost": draft.targetHost = input.value; break;
    case "targetPort": draft.targetPort = input.value; break;
    case "scheme": {
      const scheme = input.value;
      if (scheme !== "http" && scheme !== "https" && scheme !== "rdp" && scheme !== "vnc") break;
      const previous = draft.scheme;
      draft.scheme = scheme;
      const desktop = desktopProtocol(scheme);
      const path = input.form?.querySelector<HTMLInputElement>("[name=path]");
      if (path) {
        path.disabled = desktop;
        path.required = !desktop;
        path.closest<HTMLElement>("[data-browser-path]")!.hidden = desktop;
      }
      const port = input.form?.querySelector<HTMLInputElement>("[name=targetPort]");
      const defaults = { http: "", https: "443", rdp: "3389", vnc: "5900" };
      if (port && (!port.value || port.value === defaults[previous])) port.value = draft.targetPort = defaults[scheme];
      break;
    }
    case "path": draft.path = input.value; break;
  }
}

async function act(dialog: ShortcutDialog, work: () => Promise<void>): Promise<void> {
  if (dialog.busy || state.shortcutDialog !== dialog) return;
  dialog.busy = true;
  dialog.error = undefined;
  render();
  try {
    await work();
    if (state.shortcutDialog === dialog) await load(dialog);
  } catch (error) {
    if (!(error instanceof OperationCancelledError)) dialog.error = errorText(error);
  } finally {
    dialog.busy = false;
    // The usual SSH prompts temporarily replace the shortcut dialog.
    if (state.shortcutDialog === dialog && (state.modal === null || state.modal === "service-shortcuts")) {
      state.modal = "service-shortcuts";
      render();
    }
  }
}

export async function saveServiceShortcutForm(form: HTMLFormElement): Promise<void> {
  const dialog = state.shortcutDialog;
  if (!dialog?.draft) return;
  const fields = new FormData(form);
  const input = {
    id: dialog.draft.id,
    serverId: dialog.serverId,
    name: String(fields.get("name") ?? ""),
    targetHost: String(fields.get("targetHost") ?? ""),
    targetPort: Number(fields.get("targetPort")),
    scheme: String(fields.get("scheme") ?? "http"),
    path: desktopProtocol(dialog.draft.scheme) ? "/" : String(fields.get("path") ?? "/"),
  };
  await act(dialog, async () => {
    await invokeCommand<ServiceShortcut>("save_service_shortcut", { input });
    dialog.draft = undefined;
  });
}

export async function runServiceShortcut(action: "open" | "stop" | "delete", id: string): Promise<void> {
  const dialog = state.shortcutDialog;
  const item = dialog?.items?.find(entry => entry.id === id);
  if (!dialog || !item || dialog.busy) return;
  if (action === "delete" && !await confirm(`Delete “${item.name}”?`, { title: "Delete service shortcut", kind: "warning" })) return;
  await act(dialog, async () => {
    const args = { serverId: dialog.serverId, id };
    if (action === "open") {
      await launchSavedService(dialog.serverId, id, item.scheme, () => state.shortcutDialog === dialog);
    } else {
      await invokeCommand(`${action}_service_shortcut`, args);
    }
  });
}

export async function launchSavedService(serverId: string, id: string, scheme?: ServiceShortcut["scheme"], current = () => true): Promise<void> {
  const args = { serverId, id };
  const cached = state.shortcutDialog?.serverId === serverId ? state.shortcutDialog.items?.find(entry => entry.id === id) : undefined;
  const item = cached ?? (!scheme || desktopProtocol(scheme)
    ? (await invokeCommand<ServiceShortcutEntry[]>("get_service_shortcuts", { serverId })).find(entry => entry.id === id) : undefined);
  if (!scheme && !item) throw new Error("The saved service shortcut no longer exists.");
  if (item?.scheme === "vnc" || item?.scheme === "rdp") {
    if (current()) openDesktopScreen(serverId, item.targetHost, item.targetPort, item.scheme);
  } else {
    if (scheme && desktopProtocol(scheme)) throw new Error("The saved desktop shortcut no longer exists.");
    const url = await invokeCommand<string>("open_service_shortcut", args);
    if (current()) await openUrl(url);
  }
}

export function dismissServiceShortcuts(): void {
  if (state.modal !== "service-shortcuts") return;
  state.shortcutDialog = null;
  if (["open_service_shortcut", "open_desktop_shortcut"].includes(state.activeOperation?.command ?? "")) cancelCurrentOperation();
}
