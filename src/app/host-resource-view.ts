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

function infrastructure(server: ServerProfile, resources: HostResources): string {
  const cluster = resources.kubernetes;
  const disabled = resources.loading || resources.infrastructureLoading ? "disabled" : "";
  const choice = (field: "context" | "namespace", values: string[], selected: string) =>
    `<select aria-label="${field === "context" ? "Kubernetes context" : "Kubernetes namespace"}"
      data-infrastructure-choice="${field}" data-resource-host="${escapeHtml(server.id)}" ${disabled}>${values.map(value =>
        `<option value="${escapeHtml(value)}" ${value === selected ? "selected" : ""}>${escapeHtml(value)}</option>`).join("")}</select>`;
  return `<div class="host-resource-group host-infrastructure">
    <button class="host-resource-group-heading" type="button" ${hostAction(server, "discover-proxmox")} ${disabled}>${resources.proxmox ? "Refresh Proxmox guests" : "Discover Proxmox guests"}</button>
    ${resources.proxmoxError ? `<p class="host-resource-status" role="status">${escapeHtml(resources.proxmoxError)}</p>` : ""}
    ${resources.proxmox ? resources.proxmox.length ? `<ul>${resources.proxmox.map(guest =>
      `<li class="host-infrastructure-row"><strong>${escapeHtml(guest.name || String(guest.vmid))}</strong><small>${guest.type === "qemu" ? "VM" : "LXC"} ${guest.vmid} · ${escapeHtml(guest.node)} · ${escapeHtml(guest.status ?? "Unknown")}</small><button type="button" class="button button-quiet" ${hostAction(server, "open-proxmox-console")} data-node="${escapeHtml(guest.node)}" data-vm-kind="${guest.type}" data-vmid="${guest.vmid}">Open console</button></li>`).join("")}</ul>`
      : '<p class="host-resource-status">No Proxmox guests</p>' : ""}
    <button class="host-resource-group-heading" type="button" ${hostAction(server, "discover-kubernetes")} ${disabled}>${cluster ? "Refresh Kubernetes" : "Discover Kubernetes"}</button>
    ${resources.kubernetesError ? `<p class="host-resource-status" role="status">${escapeHtml(resources.kubernetesError)}</p>` : ""}
    ${cluster ? choice("context", cluster.contexts, cluster.context)
      + (cluster.namespaceError ? `<input aria-label="Kubernetes namespace" placeholder="Namespace" maxlength="256" data-infrastructure-choice="namespace" data-resource-host="${escapeHtml(server.id)}" value="${escapeHtml(cluster.namespace)}" ${disabled} />` : choice("namespace", cluster.namespaces, cluster.namespace))
      + (cluster.podError ? `<p class="host-resource-status" role="status">${escapeHtml(cluster.podError)}</p>` : "")
      + (cluster.pods.length ? `<ul>${cluster.pods.map(pod => `<li class="host-infrastructure-row"><strong>${escapeHtml(pod.name)}</strong><small>${escapeHtml(pod.phase)}</small></li>`).join("")}</ul>`
        : cluster.podError ? "" : '<p class="host-resource-status">No pods in this namespace</p>') : ""}
    ${resources.infrastructureLoading ? '<p class="host-resource-status" role="status">Reading inventory…</p>' : ""}
  </div>`;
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
    ${infrastructure(server, resources)}
  </section>`;
}

export function hostResourceAccessory(server: ServerProfile): { revision: string; render(): string } | undefined {
  const resources = hostResourceInventory.get(server);
  if (!resources?.expanded) return;
  const revision = JSON.stringify([resources.revision, server.name]);
  return { revision, render: () => renderHostResources(server, resources, revision) };
}
