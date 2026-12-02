import { escapeHtml } from "./format.ts";
import { enhanceSelects, syncCustomSelect } from "./select-controls.ts";

export const DEFAULT_INTERFACE_FONT = "system";
export const INTERFACE_FONTS = [
  { id: DEFAULT_INTERFACE_FONT, label: "System default", family: "" },
  { id: "arial", label: "Arial", family: 'Arial, "Liberation Sans", Helvetica, sans-serif' },
  { id: "helvetica", label: "Helvetica", family: '"Helvetica Neue", Helvetica, "Liberation Sans", Arial, sans-serif' },
  { id: "verdana", label: "Verdana", family: 'Verdana, "DejaVu Sans", sans-serif' },
  { id: "trebuchet", label: "Trebuchet MS", family: '"Trebuchet MS", "Liberation Sans", sans-serif' },
  { id: "georgia", label: "Georgia", family: 'Georgia, "Liberation Serif", "DejaVu Serif", serif' },
  { id: "times-new-roman", label: "Times New Roman", family: '"Times New Roman", "Liberation Serif", Times, serif' },
  { id: "jetbrains-mono", label: "JetBrains Mono", family: '"JetBrains Mono", monospace' },
] as const;

type PresetFont = typeof INTERFACE_FONTS[number]["id"];
export type InterfaceFont = PresetFont | `installed:${string}`;
export interface InstalledInterfaceFont { id: `installed:${string}`; label: string; family: string }

export function installedInterfaceFont(name: string): InstalledInterfaceFont | undefined {
  if (/[\p{Cc}\u2028\u2029]/u.test(name)) return;
  const label = name.trim();
  if (!label) return;
  return { id: `installed:${label}`, label, family: `"${label.replace(/[\\"]/g, "\\$&")}", system-ui, sans-serif` };
}

export function findInterfaceFont(id: string) {
  if (id.startsWith("installed:")) return installedInterfaceFont(id.slice("installed:".length));
  return INTERFACE_FONTS.find(font => font.id === id);
}

export function currentInterfaceFont(document: Document): InterfaceFont {
  return findInterfaceFont(document.documentElement.dataset.interfaceFont ?? "")?.id ?? DEFAULT_INTERFACE_FONT;
}

export function renderInterfaceFontSelect(id: InterfaceFont): string {
  const current = findInterfaceFont(id);
  const installed = current?.id.startsWith("installed:") ? current : undefined;
  const options = INTERFACE_FONTS.map(font => `<option value="${font.id}"${font.id === id ? " selected" : ""}>${font.label}</option>`).join("");
  return `<select data-field="interface-font" aria-label="Interface font">${options}${installed ? `<option value="${escapeHtml(installed.id)}" data-installed-font-option selected>${escapeHtml(installed.label)}</option>` : ""}</select>`;
}

export function applyInterfaceFont(document: Document, id: InterfaceFont): void {
  const root = document.documentElement;
  if (root.dataset.interfaceFont !== id) {
    const { family } = findInterfaceFont(id)!;
    if (family) root.style.setProperty("--interface-font", family);
    else root.style.removeProperty("--interface-font");
    root.dataset.interfaceFont = id;
  }
  const select = document.querySelector<HTMLSelectElement>('select[data-field="interface-font"]');
  const control = select?.closest<HTMLElement>(".interface-font-control");
  if (!select || !control) return;
  const installed = id.startsWith("installed:") ? id : undefined;
  if (select.querySelector<HTMLOptionElement>("[data-installed-font-option]")?.value !== installed) {
    const focused = control.contains(document.activeElement);
    control.innerHTML = renderInterfaceFontSelect(id);
    enhanceSelects(control);
    if (focused) control.querySelector<HTMLButtonElement>(".custom-select-trigger")?.focus({ preventScroll: true });
  } else if (select.value !== id) {
    select.value = id;
    const picker = select.closest<HTMLElement>(".custom-select");
    if (picker) syncCustomSelect(picker);
  }
}
