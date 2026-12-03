import { invoke } from "@tauri-apps/api/core";
import { errorText } from "./command-client";
import { configureConnectionGroupLibrary } from "./connection-groups";
import { escapeHtml } from "./format";
import { confirm, requestTextInput } from "./modals";
import { render } from "./render";
import { state } from "./state";
import { showToast } from "./toasts";
import type { LibrarySelection } from "../types";

export async function refreshLibraryProfiles(): Promise<void> {
  const selection = await invoke<LibrarySelection>("get_library_profiles");
  const previous = state.librarySelection.activeId;
  state.librarySelection = selection;
  if (previous !== selection.activeId) configureConnectionGroupLibrary(selection.activeId);
  if (!state.loading) render();
}

export async function showLibraryProfiles(): Promise<void> {
  state.librarySelection = await invoke<LibrarySelection>("get_library_profiles");
  state.modal = "library-profiles";
  render();
}

export function libraryProfilesContent(): string {
  const { activeId, profiles } = state.librarySelection;
  return `<div class="modal-body form-stack">
    <p>Each library has its own connections, credential vault, transfers, and saved workspaces.</p>
    <div class="library-profile-list">${profiles.map(profile => {
      const current = profile.id === activeId;
      return `<div class="library-profile-row"><strong>${escapeHtml(profile.name)}</strong>
        <div class="row-actions">
          ${current ? '<span class="state-label good">Active</span>' : `<button type="button" class="button button-quiet" data-action="switch-library-profile" data-profile-id="${profile.id}">Switch</button>`}
          <button type="button" class="button button-quiet" data-action="rename-library-profile" data-profile-id="${profile.id}" aria-label="Rename ${escapeHtml(profile.name)}">Rename</button>
        </div></div>`;
    }).join("")}</div>
    <div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">Done</button>
      <button type="button" class="button button-primary" data-action="add-library-profile">New library</button></div>
  </div>`;
}

export async function editLibraryProfile(id?: string): Promise<void> {
  const entry = state.librarySelection.profiles.find(profile => profile.id === id);
  if (id && !entry) return;
  const name = await requestTextInput({ title: entry ? "Rename library" : "New connection library", label: "Library name", defaultValue: entry?.name ?? "" });
  try {
    if (name?.trim()) await invoke("save_library_profile", { id, name });
    await showLibraryProfiles();
  } catch (error) {
    state.modal = "library-profiles";
    render();
    showToast(errorText(error), "info");
  }
}

export async function switchLibraryProfile(id: string): Promise<void> {
  const profile = state.librarySelection.profiles.find(entry => entry.id === id);
  if (!profile || profile.id === state.librarySelection.activeId) return;
  if (!await confirm(`Save the current layouts and restart Ternway in “${profile.name}”?`,
    { title: "Switch connection library", kind: "warning", confirmLabel: "Switch and restart" })) return;
  try { await invoke("switch_library_profile", { id }); }
  catch (error) { showToast(errorText(error), "info"); }
}
