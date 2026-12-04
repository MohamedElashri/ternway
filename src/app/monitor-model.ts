import type { DiskUsage, MemoryStats, SwapStats } from "../types";

export interface MonitorSample {
  hostname: string | null;
  cpuPercent: number | null;
  memory: MemoryStats | null;
  swap: SwapStats | null;
  disks: DiskUsage[];
  load: number | null;
  uptimeSeconds: number | null;
  temperatureC: number | null;
}

export type MonitorCheck = { at: number; sample: MonitorSample } | { at: number; error: string };
export type MonitorStatus = "healthy" | "warning" | "critical" | "failed" | "pending";
export interface MonitorPreferences { watched: string[]; warning: number; critical: number }
export const defaultMonitorPreferences: MonitorPreferences = { watched: [], warning: 80, critical: 95 };

export function validThresholds(warning: number, critical: number): boolean {
  return Number.isInteger(warning) && Number.isInteger(critical) && warning >= 1 && critical <= 100 && warning < critical;
}

export function monitorStatus(check: MonitorCheck | undefined, thresholds: MonitorPreferences): MonitorStatus {
  if (!check) return "pending";
  if ("error" in check) return "failed";
  const { cpuPercent, memory, swap, disks } = check.sample;
  const rootDisk = disks.find(disk => disk.mount === "/");
  const used = Math.max(cpuPercent ?? 0, memory?.percent ?? 0, swap?.percent ?? 0, rootDisk?.percent ?? 0);
  if (used >= thresholds.critical) return "critical";
  if (used >= thresholds.warning) return "warning";
  return "healthy";
}

export function restoreMonitorPreferences(value: string | null): MonitorPreferences {
  try {
    const stored = JSON.parse(value ?? "null") as Partial<MonitorPreferences> | null;
    if (stored && Array.isArray(stored.watched) && stored.watched.every(id => typeof id === "string")
      && typeof stored.warning === "number" && typeof stored.critical === "number" && validThresholds(stored.warning, stored.critical)) {
      return { watched: [...new Set(stored.watched)], warning: stored.warning, critical: stored.critical };
    }
  } catch { /* Start with defaults if preferences cannot be read. */ }
  return { ...defaultMonitorPreferences };
}
