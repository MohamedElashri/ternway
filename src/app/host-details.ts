import { invoke } from "@tauri-apps/api/core";
import type { ServerProfile } from "../types";
import { refreshConnectionLibrary } from "./connection-sidebar";
import { errorText, OperationCancelledError } from "./command-client";
import { render } from "./render";
import { invokeCommand } from "./session";
import { connectedServerIds, state } from "./state";

const pendingDiscovery = new Set<string>();

/** Collect metadata quietly after authentication, with a freshness check on disk. */
export function discoverHostDetails(serverId: string): void {
  if (pendingDiscovery.has(serverId)) return;
  pendingDiscovery.add(serverId);
  void invoke("refresh_remote_host", { serverId, ifStale: true, publicIp: false })
    .catch(() => undefined)
    .finally(() => pendingDiscovery.delete(serverId));
}

export function openHostDetails(serverId: string): void {
  if (!state.snapshot.servers.some(server => server.id === serverId)) return;
  state.hostDetails = { serverId };
  state.modal = "host-details";
  render();
}

export function hostDetailsRestriction(server: ServerProfile): string | undefined {
  if (server.authMethod !== "openSsh") return;
  if (server.openSsh?.shareConnection === false) return "Enable connection sharing to refresh details for this OpenSSH host.";
  if (!connectedServerIds.has(server.id)) return "Authenticate in the host’s terminal before refreshing its details.";
}

export async function refreshHostDetails(publicIp = false): Promise<void> {
  const dialog = state.hostDetails;
  const server = state.snapshot.servers.find(item => item.id === dialog?.serverId);
  if (!server || !dialog || dialog.busy || state.activeOperation || hostDetailsRestriction(server)) return;
  dialog.busy = publicIp ? "publicIp" : "details";
  dialog.error = "";
  render();
  try {
    await invokeCommand("refresh_remote_host", { serverId: server.id, ifStale: false, publicIp });
    await refreshConnectionLibrary();
  } catch (error) {
    if (!(error instanceof OperationCancelledError)) dialog.error = errorText(error);
  } finally {
    dialog.busy = undefined;
    if (state.hostDetails === dialog && (!state.modal || state.modal === "host-details")) {
      state.modal = "host-details";
      render();
    }
  }
}
