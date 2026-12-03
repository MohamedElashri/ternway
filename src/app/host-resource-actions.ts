import type { ComposeProject, DockerPage, ServerProfile } from "../types";
import { forwardPort } from "./actions/admin";
import { openComposeLogs, openContainerLogs, openDockerTerminal } from "./actions/containers";
import { mergeDockerPage } from "./actions/remote";
import { hostResourceInventory, publishedTcpPorts, type ClusterInventory, type VirtualGuest } from "./host-resource-inventory";
import { renderConnectionSidebar } from "./render";
import { invokeCommand } from "./session";
import { DOCKER_PAGE_SIZE, state } from "./state";
import { showToast } from "./toasts";
import { selectServer, setView } from "./workspace";

function loadHostResources(server: ServerProfile, more = false): Promise<void> {
  return hostResourceInventory.load(server, {
    containers: offset => invokeCommand<DockerPage>("get_docker", { serverId: server.id, section: "containers", offset, limit: DOCKER_PAGE_SIZE }),
    compose: () => invokeCommand<ComposeProject[]>("get_compose_projects", { serverId: server.id }),
    current: () => state.snapshot.servers.some(item => item.id === server.id && hostResourceInventory.get(item)),
    changed: renderConnectionSidebar,
  }, more);
}

export async function toggleHostResources(serverId: string): Promise<void> {
  const server = state.snapshot.servers.find(item => item.id === serverId);
  if (!server || server.authMethod === "openSsh") return;
  const before = hostResourceInventory.get(server);
  if (!before && state.activeOperation) { showToast("Wait for the current host operation to finish.", "info"); return; }
  hostResourceInventory.toggle(server);
  renderConnectionSidebar();
  if (!before) await loadHostResources(server);
}

export async function refreshHostResources(serverId: string, more = false): Promise<void> {
  const server = state.snapshot.servers.find(item => item.id === serverId);
  if (!server || server.authMethod === "openSsh") return;
  if (hostResourceInventory.get(server)?.loading) return;
  if (state.activeOperation) { showToast("Wait for the current host operation to finish.", "info"); return; }
  await loadHostResources(server, more);
}

export async function discoverInfrastructure(
  serverId: string,
  kind: "proxmox" | "kubernetes",
  selection?: { context?: string; namespace?: string },
): Promise<void> {
  const server = state.snapshot.servers.find(item => item.id === serverId);
  const resources = server && hostResourceInventory.get(server);
  if (!server || !resources || server.authMethod === "openSsh") return;
  if (state.activeOperation) { showToast("Wait for the current host operation to finish.", "info"); return; }
  const args = { serverId, context: selection?.context, namespace: selection?.namespace };
  await hostResourceInventory.discover(server, kind === "proxmox"
    ? { kind, read: () => invokeCommand<VirtualGuest[]>("discover_proxmox", { serverId }) }
    : { kind, read: () => invokeCommand<ClusterInventory>("discover_kubernetes", args) }, renderConnectionSidebar);
}

export async function openHostResource(action: string, target: DOMStringMap): Promise<void> {
  const server = state.snapshot.servers.find(item => item.id === target.resourceHost);
  if (!server || server.authMethod === "openSsh") return;
  const resources = hostResourceInventory.get(server);
  if (!resources) return;
  const container = resources.containers?.containers.find(item => item.id === target.resourceContainer);
  if (action === "host-resource-forward") {
    const binding = target.resourceBinding;
    if (binding && container?.state.trim().toLowerCase() === "running" && publishedTcpPorts(container.ports).includes(binding)) {
      await forwardPort(binding, server.id);
    }
    return;
  }

  if (state.activeServerId !== server.id) await selectServer(server.id);
  if (state.activeServerId !== server.id || !state.snapshot.servers.some(item => item.id === server.id && hostResourceInventory.get(item) === resources)) return;
  const workspaceId = state.activeWorkspaceTabId;
  if (action === "host-resource-shell") {
    if (container && resources.containers) await openDockerTerminal(container.id, { runtime: resources.containers.runtime, container });
    return;
  }

  const compose = action.startsWith("host-resource-compose");
  state.containerPlatformTab = compose ? "compose" : "runtime";
  if (compose) {
    if (resources.projects && state.composeProjectsServerId !== server.id) {
      state.composeProjects = resources.projects;
      state.composeProjectsServerId = server.id;
    }
  } else {
    state.dockerTab = "containers";
    if (resources.containers && !state.dockerLoaded.containers) mergeDockerPage(resources.containers);
  }
  await setView("docker");
  if (state.activeWorkspaceTabId !== workspaceId || state.activeServerId !== server.id || state.activeView !== "docker" || state.containerPlatformTab !== (compose ? "compose" : "runtime")) return;
  if (action === "host-resource-container-logs" && container) {
    await openContainerLogs({ source: "container", label: container.name || container.id, container: container.id });
  }
  if (action === "host-resource-compose-logs") {
    const project = resources.projects?.find(item => item.path === target.resourceProject);
    if (project) await openComposeLogs(project.path, project.name);
  }
}
