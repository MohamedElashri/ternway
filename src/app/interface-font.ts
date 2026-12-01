import { syncCustomSelect } from "./select-controls.ts";

export const DEFAULT_INTERFACE_FONT = "system";
export const INTERFACE_FONTS = [
  { id: DEFAULT_INTERFACE_FONT, label: "System default", family: "" },
  { id: "arial", label: "Arial", family: 'Arial, "Liberation Sans", Helvetica, sans-serif' },
  { id: "georgia", label: "Georgia", family: 'Georgia, "Liberation Serif", "DejaVu Serif", serif' },
  { id: "jetbrains-mono", label: "JetBrains Mono", family: '"JetBrains Mono", monospace' },
] as const;

export type InterfaceFont = typeof INTERFACE_FONTS[number]["id"];

export function findInterfaceFont(id: string) {
  return INTERFACE_FONTS.find(font => font.id === id);
}

export function currentInterfaceFont(document: Document): InterfaceFont {
  return findInterfaceFont(document.documentElement.dataset.interfaceFont ?? "")?.id ?? DEFAULT_INTERFACE_FONT;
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
  if (select && select.value !== id) {
    select.value = id;
    const picker = select.closest<HTMLElement>(".custom-select");
    if (picker) syncCustomSelect(picker);
  }
}
