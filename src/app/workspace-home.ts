import { icon } from "../icons.ts";
import type { ServerProfile } from "../types.ts";
import { connectionAccent, renderConnectionLabel } from "./connection-appearance.ts";
import { escapeHtml } from "./format.ts";
import { hostEndpoint } from "./host-details-view.ts";

export function homeConnections(servers: readonly ServerProfile[]): ServerProfile[] {
  return servers.filter(server => server.favorite || server.lastConnectedAt).sort((left, right) =>
    Number(right.favorite) - Number(left.favorite)
    || (right.lastConnectedAt ?? "").localeCompare(left.lastConnectedAt ?? "")
    || left.name.localeCompare(right.name)).slice(0, 6);
}

function homeAction(action: string, glyph: string, title: string, description: string, primary = false): string {
  return `<button type="button" class="home-action${primary ? " home-action-primary" : ""}" data-action="${action}">
    <span class="home-action-icon">${icon(glyph)}</span>
    <span class="home-action-copy"><strong>${title}</strong><small>${description}</small></span>${icon("chevron")}
  </button>`;
}

export function renderWorkspaceHome(servers: readonly ServerProfile[], localOpen: boolean, connected: (server: ServerProfile) => boolean): string {
  const spotlight = homeConnections(servers);
  return `<section class="workspace-home" aria-labelledby="workspace-home-title">
    <div class="workspace-home-intro">
      <h1 id="workspace-home-title">Workspace</h1>
      <p>Open a shell on this machine, connect to a server, or pick up a saved layout.</p>
    </div>
    <div class="home-action-grid">
      ${homeAction("open-local", "terminalSmall", localOpen ? "Local terminal" : "Open local terminal", "Run a shell on this machine", true)}
      ${homeAction("add-server", "server", "New SSH connection", "Set up access to a remote host")}
      ${homeAction("workspace-library", "layout", "Saved workspaces", "Resume a saved layout")}
    </div>
    ${spotlight.length ? `<section class="home-connections" aria-labelledby="home-connections-title">
      <h2 id="home-connections-title">Favorites and recent connections</h2>
      <div class="home-connection-grid">${spotlight.map(server => `
        <button type="button" class="home-connection" data-server-id="${escapeHtml(server.id)}"${connectionAccent(server.appearance)}>
          <span class="home-connection-icon">${icon(server.favorite ? "star" : "server")}</span>
          <span class="home-connection-copy"><strong>${escapeHtml(server.name)}</strong><small>${escapeHtml(hostEndpoint(server))}</small></span>
          ${renderConnectionLabel(server.appearance)}${connected(server) ? '<span class="connection-dot online" role="img" aria-label="Connected"></span>' : icon("chevron")}
        </button>`).join("")}</div>
    </section>` : `<section class="home-library-prompt">
      <div><h2>${servers.length ? "Connection library" : "Already have an SSH config?"}</h2><p>${servers.length ? "Search by host, folder, tag, or observed address." : "Bring your existing hosts into Ternway."}</p></div>
      <button type="button" class="button button-quiet" data-action="${servers.length ? "find-connection" : "import-ssh-config"}">${icon(servers.length ? "search" : "download")} ${servers.length ? "Find a connection" : "Import SSH config"}</button>
    </section>`}
  </section>`;
}
