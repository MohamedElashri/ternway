import projectLicense from "../../LICENSE?raw";
import fontLicense from "@fontsource/jetbrains-mono/LICENSE?raw";
import apacheLicense from "../../src-tauri/src/vnc/engine/LICENSE-APACHE?raw";
import vncNotices from "../../src-tauri/src/vnc/engine/NOTICE?raw";
import vncLicense from "../../src-tauri/src/vnc/engine/LICENSE-MIT?raw";
import { invoke } from "@tauri-apps/api/core";
import { BRAND, buildSummary, type BuildMetadata } from "./brand";
import { escapeHtml } from "./format";
import appIcon from "../app-icon.svg";

let metadata: BuildMetadata | null = null;
export async function loadAboutMetadata(): Promise<void> {
  metadata = await invoke<BuildMetadata>("app_metadata");
}
export function aboutBuildSummary(): string {
  return metadata ? buildSummary(metadata) : "Ternway — build details unavailable";
}
export function renderAboutContent(embedded = false): string {
  return `<div class="about-content">
    <div class="about-brand"><img src="${appIcon}" alt="" width="96" height="96"/><div><h3>Ternway</h3><p>${metadata ? `Version ${escapeHtml(metadata.version)}` : "Loading version…"}</p></div></div>
    <h4>Your machines. One workspace.</h4><p class="about-description">Local shells, organized SSH connections and server tools together on macOS and Linux.</p>
    <nav class="about-links" aria-label="Project links">${[["website","Project website"],["source","Source code"],["issues","Report an issue"],["releases","Release notes"]].map(([key,label]) => `<button type="button" class="button button-quiet" data-action="open-project-link" data-project-link="${key}">${label}</button>`).join("")}</nav>
    <dl class="about-details"><div><dt>Created by</dt><dd>${BRAND.author}</dd></div><div><dt>License</dt><dd>MIT</dd></div><div><dt>Built with</dt><dd>Rust and Tauri</dd></div><div><dt>Terminal engine</dt><dd>libghostty-vt 1.0.1 (native)</dd></div><div><dt>Configuration</dt><dd>Ghostty-style syntax</dd></div><div><dt>This build</dt><dd>${metadata ? `${escapeHtml(metadata.os)} / ${escapeHtml(metadata.arch)}${metadata.debug ? " · Development" : ""}` : "Loading…"}</dd></div></dl>
    <button type="button" class="button button-quiet" data-action="open-project-link" data-project-link="license">License and credits on GitHub</button>
    <details class="theme-credits"><summary>MIT license and third-party credits</summary><pre>${escapeHtml(projectLicense)}</pre></details>
    <details class="theme-credits"><summary>JetBrains Mono font license</summary><pre>${escapeHtml(fontLicense)}</pre></details>
    <details class="theme-credits"><summary>Apache License 2.0</summary><pre>${escapeHtml(apacheLicense)}</pre></details>
    <details class="theme-credits"><summary>VNC engine notices</summary><pre>${escapeHtml(vncNotices)}\n${escapeHtml(vncLicense)}</pre></details>
    <div class="about-footer"><button class="button button-quiet" data-action="copy-build-info" ${metadata ? "" : "disabled"}>Copy build details</button><button class="button button-quiet" data-action="check-updates">Check for updates…</button></div>
    ${embedded ? "" : `<div class="modal-actions"><button class="button button-quiet" data-action="credential-settings">Settings</button><button class="button button-primary" data-action="close-modal">Done</button></div>`}
  </div>`;
}
