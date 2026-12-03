import { errorText } from "./command-client.ts";
import { escapeHtml } from "./format.ts";

export interface TailscalePeer {
  id: string;
  name: string;
  host: string;
  addresses: string[];
  os: string;
  online: boolean;
  savedAs: string | null;
}

type Selection = Pick<TailscalePeer, "id" | "host">;
interface SaveResult { added: string[]; skipped: string[]; error: string | null }
interface ImportEffects {
  read(): Promise<TailscalePeer[]>;
  save(selections: Selection[], username: string, group: string | null): Promise<SaveResult>;
  refresh(): Promise<void>;
  current(form: HTMLFormElement): boolean;
}

const field = <T extends HTMLElement>(form: HTMLFormElement, name: string) => form.elements.namedItem(name) as T;
const rows = (form: HTMLFormElement) => [...form.querySelectorAll<HTMLLabelElement>("[data-tail-device]")];
const checkbox = (row: HTMLLabelElement) => row.querySelector<HTMLInputElement>("input")!;

function notice(form: HTMLFormElement, message: string, error = false): void {
  const output = form.querySelector<HTMLElement>("[data-import-error]")!;
  output.textContent = message;
  output.dataset.kind = error ? "error" : "status";
  output.setAttribute("role", error ? "alert" : "status");
}

export function renderTailscaleImportForm(defaultFolder: string, folders: string[]): string {
  const destinations = folders.map(folder => `<option value="path:${escapeHtml(folder)}">${escapeHtml(folder)}</option>`).join("");
  return `<form class="modal-body import-flow" data-form="tailscale-import" data-connection-id="tailscale-import">
    <fieldset class="import-options" data-tail-review hidden disabled>
      <div class="import-list-tools">
        <label class="field"><span class="sr-only">Find a device</span><input type="search" name="query" placeholder="Find a device…" aria-controls="tailscale-devices" /></label>
        <button type="button" class="button button-quiet" data-action="select-visible-tailscale">Select shown</button>
        <button type="button" class="button button-quiet" data-action="clear-tailscale-selection">Clear selection</button>
      </div>
      <output data-tail-count aria-live="polite"></output>
      <div id="tailscale-devices" data-import-hosts role="group" aria-label="Tailscale devices"></div>
      <div class="form-grid">
        <label class="field"><span>SSH username</span><input name="username" maxlength="64" spellcheck="false" placeholder="OpenSSH default" /></label>
        <label class="field"><span>Folder for new connections</span><select name="folder"><option value="">${escapeHtml(defaultFolder || "Default")}</option>${destinations}<option value="new">Create a folder…</option></select></label>
        <label class="field field-wide" data-tail-new-folder hidden><span>New folder name</span><input name="groupName" placeholder="Home lab / Tailscale" disabled /></label>
      </div>
    </fieldset>
    <div class="import-feedback"><p data-import-error role="status" aria-live="polite"></p></div>
    <div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">Close</button><div class="modal-actions-right">
      <button type="button" class="button button-quiet" data-action="refresh-tailscale">Refresh devices</button>
      <button type="submit" class="button button-primary" disabled>Import devices</button>
    </div></div>
  </form>`;
}

function renderPeer(peer: TailscalePeer, selected: boolean): string {
  const detail = [peer.host, ...peer.addresses.filter(address => address !== peer.host), peer.os].filter(Boolean).join(" · ");
  return `<label class="import-host" data-tail-device data-tail-match="${escapeHtml(`${peer.name} ${detail} ${peer.savedAs ?? ""}`.toLowerCase())}">
    <input type="checkbox" name="hosts" value="${escapeHtml(peer.id)}" ${peer.savedAs ? "disabled" : selected ? "checked" : ""} />
    <span class="import-host-copy"><span class="import-host-title"><strong>${escapeHtml(peer.name)}</strong>
      <span class="import-badge">${peer.online ? "Online" : "Offline"}</span><span class="import-badge import-badge-update" data-tail-badge ${peer.savedAs ? "" : "hidden"}>Already saved</span></span>
      <small>${escapeHtml(detail)}</small><small ${peer.savedAs ? "" : "hidden"}>${peer.savedAs ? `Saved as ${escapeHtml(peer.savedAs)}` : ""}</small>
    </span></label>`;
}

/** Keep review controls live while other parts of the desktop redraw. */
export class TailscaleImportController {
  private peers: TailscalePeer[] = [];
  private generation = 0;
  private busy = false;
  private readonly effects: ImportEffects;

  constructor(effects: ImportEffects) {
    this.effects = effects;
  }

  reset(): void {
    this.generation++;
    this.peers = [];
    this.busy = false;
  }

  update(form: HTMLFormElement): void {
    const query = field<HTMLInputElement>(form, "query").value.trim().toLowerCase();
    const available = Boolean(this.peers.length);
    const review = form.querySelector<HTMLFieldSetElement>("[data-tail-review]")!;
    review.hidden = !available;
    review.disabled = this.busy || !available;
    const matches = rows(form);
    for (const row of matches) row.hidden = !row.dataset.tailMatch?.includes(query);
    const checked = matches.filter(row => checkbox(row).checked && !checkbox(row).disabled).length;
    const selectable = matches.some(row => !row.hidden && !checkbox(row).disabled && !checkbox(row).checked);
    const selected = matches.some(row => checkbox(row).checked);
    form.querySelector<HTMLOutputElement>("[data-tail-count]")!.textContent = available
      ? `${checked} selected · ${matches.filter(row => !row.hidden).length} shown`
      : "";
    const folder = field<HTMLSelectElement>(form, "folder");
    const trigger = folder.closest(".custom-select")?.querySelector<HTMLButtonElement>(".custom-select-trigger");
    if (trigger) trigger.disabled = review.disabled;
    const customFolder = folder.value === "new";
    const name = field<HTMLInputElement>(form, "groupName");
    name.disabled = !customFolder;
    name.required = customFolder;
    form.querySelector<HTMLElement>("[data-tail-new-folder]")!.hidden = !customFolder;
    form.querySelector<HTMLButtonElement>('[data-action="refresh-tailscale"]')!.disabled = this.busy;
    form.querySelector<HTMLButtonElement>('[data-action="select-visible-tailscale"]')!.disabled = !selectable;
    form.querySelector<HTMLButtonElement>('[data-action="clear-tailscale-selection"]')!.disabled = !selected;
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    submit.disabled = this.busy || !checked;
    submit.textContent = checked ? `Import ${checked} device${checked === 1 ? "" : "s"}` : "Import devices";
  }

  select(form: HTMLFormElement, checked: boolean): void {
    if (this.busy) return;
    for (const row of rows(form)) {
      if (!checkbox(row).disabled && (!checked || !row.hidden)) checkbox(row).checked = checked;
    }
    this.update(form);
  }

  async load(form: HTMLFormElement): Promise<void> {
    if (this.busy) return;
    const generation = this.generation;
    const checked = new Set(rows(form).filter(row => checkbox(row).checked).map(row => checkbox(row).value));
    const selected = new Map(this.peers.filter(peer => checked.has(peer.id)).map(peer => [peer.id, peer.host]));
    const list = form.querySelector<HTMLElement>("[data-import-hosts]")!;
    this.busy = true;
    notice(form, "Reading Tailscale devices…");
    this.update(form);
    try {
      const peers = await this.effects.read();
      if (generation !== this.generation || !this.effects.current(form)) return;
      this.peers = peers;
      list.innerHTML = peers.map(peer => renderPeer(peer, selected.get(peer.id) === peer.host)).join("");
      notice(form, peers.length ? "" : "No peer devices are visible to the active tailnet.");
    } catch (error) {
      if (generation !== this.generation || !this.effects.current(form)) return;
      this.peers = [];
      list.replaceChildren();
      notice(form, errorText(error), true);
    } finally {
      if (generation === this.generation) {
        this.busy = false;
        if (this.effects.current(form)) this.update(form);
      }
    }
  }

  async submit(form: HTMLFormElement): Promise<void> {
    if (this.busy || !form.reportValidity()) return;
    const ids = new Set(rows(form).filter(row => checkbox(row).checked && !checkbox(row).disabled).map(row => checkbox(row).value));
    const selections = this.peers.filter(peer => ids.has(peer.id)).map(({ id, host }) => ({ id, host }));
    if (!selections.length) return;
    const username = field<HTMLInputElement>(form, "username").value.trim();
    const folder = field<HTMLSelectElement>(form, "folder").value;
    const group = folder === "new" ? field<HTMLInputElement>(form, "groupName").value.trim() : folder.slice("path:".length);
    const generation = this.generation;
    this.busy = true;
    notice(form, "Saving selected devices…");
    this.update(form);
    try {
      const result = await this.effects.save(selections, username, group || null);
      const summary = `${result.added.length} added · ${result.skipped.length} already saved`;
      const message = result.error ? `${summary}. ${result.error}` : summary;
      if (generation === this.generation && this.effects.current(form)) {
        const added = new Set(result.added);
        const skipped = new Set(result.skipped);
        for (const row of rows(form)) {
          const input = checkbox(row);
          const created = added.has(input.value);
          if (!created && !skipped.has(input.value)) continue;
          input.checked = false;
          input.disabled = true;
          const badge = row.querySelector<HTMLElement>("[data-tail-badge]")!;
          badge.hidden = false;
          badge.textContent = created ? "Imported" : "Already saved";
        }
        notice(form, message, Boolean(result.error));
      }
      if (result.added.length) {
        try {
          await this.effects.refresh();
        } catch (error) {
          if (generation === this.generation && this.effects.current(form)) {
            notice(form, `${message}. Could not refresh the connection library. ${errorText(error)}`, true);
          }
        }
      }
    } catch (error) {
      if (generation === this.generation && this.effects.current(form)) notice(form, errorText(error), true);
    } finally {
      if (generation === this.generation) {
        this.busy = false;
        if (this.effects.current(form)) this.update(form);
      }
    }
  }
}
