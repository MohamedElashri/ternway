import type { ComposeProject, DockerPage, ServerProfile } from "../types.ts";
import { errorText, OperationCancelledError } from "./command-client.ts";
import { listeningEndpoint } from "./ports.ts";

export interface VirtualGuest {
  vmid: number;
  type: "qemu" | "lxc";
  name?: string;
  node: string;
  status?: string;
}

export interface ClusterInventory {
  contexts: string[];
  namespaces: string[];
  context: string;
  namespace: string;
  pods: { name: string; phase: string }[];
  namespaceError?: string;
  podError?: string;
}

export interface HostResources {
  expanded: boolean;
  loading: boolean;
  revision: number;
  containers?: DockerPage;
  projects?: ComposeProject[];
  containerError?: string;
  composeError?: string;
  infrastructureLoading?: "proxmox" | "kubernetes";
  proxmox?: VirtualGuest[];
  kubernetes?: ClusterInventory;
  proxmoxError?: string;
  kubernetesError?: string;
}

interface InventoryEntry extends HostResources {
  profile: string;
  containerOffset: number;
}

interface Discovery {
  containers(offset: number): Promise<DockerPage>;
  compose(): Promise<ComposeProject[]>;
  current(): boolean;
  changed(): void;
}

function profileIdentity(server: ServerProfile): string {
  return JSON.stringify([server.host, server.port, server.username, server.authMethod, server.identityId, server.passwordReference, server.keyPath, server.jumpHostId, server.openSsh]);
}

/** One discovery snapshot per saved connection in this window. */
export class HostResourceInventory {
  private entries = new Map<string, InventoryEntry>();
  private revision = 0;
  private library?: ServerProfile[];

  private entry(server: ServerProfile): InventoryEntry | undefined {
    const entry = this.entries.get(server.id);
    return entry && entry.profile === profileIdentity(server) ? entry : undefined;
  }

  get(server: ServerProfile): HostResources | undefined {
    return this.entry(server);
  }

  prune(servers: ServerProfile[]): void {
    if (this.library === servers) return;
    this.library = servers;
    const saved = new Map(servers.map(server => [server.id, server]));
    for (const [id, entry] of this.entries) {
      const server = saved.get(id);
      if (!server || entry.profile !== profileIdentity(server)) this.entries.delete(id);
    }
  }

  invalidate(serverId: string): void {
    this.entries.delete(serverId);
  }

  toggle(server: ServerProfile): HostResources {
    const entry = this.entry(server);
    if (entry) {
      entry.expanded = !entry.expanded;
      entry.revision = ++this.revision;
      return entry;
    }
    const created = { expanded: true, loading: false, revision: ++this.revision, profile: profileIdentity(server), containerOffset: 0 };
    this.entries.set(server.id, created);
    return created;
  }

  async discover(
    server: ServerProfile,
    request: { kind: "proxmox"; read: () => Promise<VirtualGuest[]> }
      | { kind: "kubernetes"; read: () => Promise<ClusterInventory> },
    changed: () => void,
  ): Promise<void> {
    const entry = this.entry(server);
    if (!entry?.expanded || entry.loading || entry.infrastructureLoading) return;
    const publish = () => { entry.revision = ++this.revision; changed(); };
    entry.infrastructureLoading = request.kind;
    if (request.kind === "proxmox") entry.proxmoxError = undefined;
    else entry.kubernetesError = undefined;
    publish();
    try {
      if (request.kind === "proxmox") entry.proxmox = await request.read();
      else entry.kubernetes = await request.read();
    } catch (error) {
      const message = error instanceof OperationCancelledError ? "Discovery cancelled." : errorText(error);
      if (request.kind === "proxmox") entry.proxmoxError = message;
      else entry.kubernetesError = message;
    } finally {
      entry.infrastructureLoading = undefined;
      if (this.entry(server) === entry) publish();
    }
  }

  async load(server: ServerProfile, source: Discovery, more = false): Promise<void> {
    const entry = this.entry(server);
    if (!entry || entry.loading || !entry.expanded || more && !entry.containers?.hasMore) return;

    const current = () => this.entries.get(server.id) === entry && source.current();
    const publish = () => { entry.revision = ++this.revision; source.changed(); };
    const errorMessage = (error: unknown) => error instanceof OperationCancelledError ? "Discovery cancelled." : errorText(error);

    entry.loading = true;
    entry.containerError = undefined;
    if (!more) entry.composeError = undefined;
    publish();

    try {
      const offset = more ? entry.containerOffset : 0;
      try {
        const page = await source.containers(offset);
        if (!current()) return;
        if (more && page.runtime !== entry.containers?.runtime) {
          entry.containerError = "The container runtime changed. Refresh resources to load the new results.";
        } else {
          const containers = new Map((more ? entry.containers?.containers ?? [] : []).map(container => [container.id, container]));
          for (const container of page.containers) containers.set(container.id, container);
          entry.containers = { ...page, containers: [...containers.values()], hasMore: page.hasMore && page.containers.length > 0 };
          // The remote offset counts records, including duplicates after a concurrent container change.
          entry.containerOffset = offset + page.containers.length;
        }
      } catch (error) {
        if (!current()) return;
        entry.containerError = errorMessage(error);
        if (error instanceof OperationCancelledError) return;
      }

      if (!more) {
        publish();
        try {
          const projects = await source.compose();
          if (current()) entry.projects = projects;
        } catch (error) {
          if (current()) entry.composeError = errorMessage(error);
        }
      }
    } finally {
      if (this.entries.get(server.id) === entry) {
        entry.loading = false;
        publish();
      }
    }
  }
}

export const hostResourceInventory = new HostResourceInventory();

/** Use only TCP ports the runtime reports as published on the SSH host. */
export function publishedTcpPorts(ports: string): string[] {
  const endpoints = new Map<string, string>();
  for (const binding of ports.split(",")) {
    const match = /^([\d.a-f:[\]*]+:\d{1,5})->\d{1,5}\/tcp$/i.exec(binding.trim());
    if (!match) continue;
    const endpoint = listeningEndpoint(match[1]);
    if (endpoint) endpoints.set(`${endpoint.host}:${endpoint.port}`, match[1]);
  }
  return [...endpoints.values()];
}
