import { escapeHtml } from "./format.ts";
import type { ConnectionAppearance } from "../types.ts";

export const CONNECTION_ACCENTS = [
  ["", "No accent"],
  ["red", "Red"],
  ["amber", "Amber"],
  ["green", "Green"],
  ["blue", "Blue"],
  ["violet", "Violet"],
] as const;

export function connectionAccentValue(appearance?: ConnectionAppearance | null): string {
  const accent = appearance?.accent;
  return accent && CONNECTION_ACCENTS.some(([value]) => value === accent) ? accent : "";
}

export function connectionAccent(appearance?: ConnectionAppearance | null): string {
  const accent = connectionAccentValue(appearance);
  return accent ? ` data-connection-accent="${accent}"` : "";
}

export function renderConnectionLabel(appearance?: ConnectionAppearance | null): string {
  return appearance?.label ? `<span class="connection-label" title="${escapeHtml(appearance.label)}">${escapeHtml(appearance.label)}</span>` : "";
}
