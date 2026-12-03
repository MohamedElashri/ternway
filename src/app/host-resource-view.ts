import { icon } from "../icons.ts";
import type { ContainerInfo, ServerProfile } from "../types.ts";
import { escapeHtml } from "./format.ts";
import { hostResourceInventory, publishedTcpPorts, type HostResources } from "./host-resource-inventory.ts";
import { listeningEndpoint } from "./ports.ts";
import { workspaceMenu, workspaceMenuItem } from "./workspace-menu.ts";

function hostAction(server: ServerProfile, action: string): string {
  return `data-action="${action}" data-resource-host="${escapeHtml(server.id)}"`;
}

function containerRow(server: ServerProfile, container: ContainerInfo): string {
  const name = escapeHtml(container.name || container.id);
  const target = `data-resource-container="${escapeHtml(container.id)}"`;
  const running = container.state.trim().toLowerCase() === "running";
  const forwards = running ? publishedTcpPorts(container.ports) : [];
  const menu = forwards.length ? workspaceMenu(
    `Ports for ${container.name || container.id}`, "network",
    forwards.map(port => workspaceMenuItem(
      `Forward port ${listeningEndpoint(port)!.port}`, "network",
      `${hostAction(server, "host-resource-forward")} ${target} data-resource-binding="${escapeHtml(port)}"`,
    )).join(""), "", "host-resource-icon",
  ) : "";

  return `<li class="host-resource-row">
    <button type="button" class="host-resource-name" ${hostAction(server, "host-resource-container-logs")} ${target} title="${name} · View logs" aria-label="View logs for ${name}">
      <span class="host-resource-name-text">${name}</span><small>${escapeHtml(container.state || "Unknown state")}</small>
    </button>
    <button type="button" class="host-resource-icon" ${hostAction(server, "host-resource-shell")} ${target} aria-label="Open shell in ${name}" title="${running ? "Open shell" : "Start the container before opening a shell"}"${running ? "" : " disabled"}>${icon("terminalSmall")}</button>
    ${menu}
  </li>`;
}

function renderHostResources(server: ServerProfile, resources: HostResources, revision: string): string {
  const containers = resources.containers?.containers ?? [];
  const projects = resources.projects ?? [];
  const serverName = escapeHtml(server.name);
  const runtime = resources.containers?.runtime ?? "";
  const runtimeLabel = runtime === "docker" ? "Docker" : runtime === "podman" ? "Podman" : runtime;
  return `<section class="host-resources" data-host-resources="${escapeHtml(server.id)}" data-host-resource-revision="${escapeHtml(revision)}" aria-label="Resources on ${serverName}">
    <div class="host-resource-heading">
      <strong>Resources</strong>
      <button type="button" class="host-resource-icon" ${hostAction(server, "refresh-host-resources")} aria-label="Refresh resources on ${serverName}" title="Refresh resources"${resources.loading ? ' aria-disabled="true"' : ""}>${icon("refresh")}</button>
      <button type="button" class="host-resource-icon" ${hostAction(server, "discover-host-resources")} aria-label="Hide resources on ${serverName}" title="Hide resources">${icon("minus")}</button>
    </div>
    ${resources.loading ? '<p class="host-resource-status" role="status">Reading resources…</p>' : ""}
    ${resources.containerError ? `<p class="host-resource-status" role="status">${escapeHtml(resources.containerError)}</p>` : ""}
    ${resources.containers ? `<div class="host-resource-group">
      <button type="button" class="host-resource-group-heading" ${hostAction(server, "host-resource-container-view")} title="Open Containers view">${escapeHtml(runtimeLabel)} containers</button>
      ${containers.length ? `<ul>${containers.map(container => containerRow(server, container)).join("")}</ul>` : '<p class="host-resource-status">No containers</p>'}
      ${resources.containers.hasMore ? `<button type="button" class="host-resource-more" ${hostAction(server, "more-host-containers")} ${resources.loading ? 'aria-disabled="true"' : ""}>More containers</button>` : ""}
    </div>` : ""}
    ${resources.composeError ? `<p class="host-resource-status" role="status">${escapeHtml(resources.composeError)}</p>` : ""}
    ${resources.projects ? `<div class="host-resource-group">
      <button type="button" class="host-resource-group-heading" ${hostAction(server, "host-resource-compose-view")} title="Open Compose projects view">Compose projects</button>
      ${projects.length ? `<ul>${projects.map(project => `<li class="host-resource-row">
        <button type="button" class="host-resource-name" ${hostAction(server, "host-resource-compose-logs")} data-resource-project="${escapeHtml(project.path)}" aria-label="View logs for ${escapeHtml(project.name)}" title="${escapeHtml(project.path)}">
          <span class="host-resource-name-text">${escapeHtml(project.name)}</span><small>${project.running} running</small>
        </button>
      </li>`).join("")}</ul>` : '<p class="host-resource-status">No Compose projects</p>'}
    </div>` : ""}
  </section>`;
}

export function hostResourceAccessory(server: ServerProfile): { revision: string; render(): string } | undefined {
  const resources = hostResourceInventory.get(server);
  if (!resources?.expanded) return;
  const revision = JSON.stringify([resources.revision, server.name]);
  return { revision, render: () => renderHostResources(server, resources, revision) };
}
