import { invoke } from "@tauri-apps/api/core";
import { currentInterfaceFont, installedInterfaceFont, type InstalledInterfaceFont } from "./interface-font";

const loadedFonts = new WeakMap<HTMLElement, InstalledInterfaceFont[]>();
const loadingFonts = new WeakSet<HTMLElement>();

export function updateInstalledFontList(input: HTMLInputElement): void {
  const panel = input.closest<HTMLElement>("[data-installed-fonts]")!;
  const fonts = loadedFonts.get(panel);
  if (!fonts) return;
  const query = input.value.trim().toLocaleLowerCase();
  const current = currentInterfaceFont(input.ownerDocument);
  const list = panel.querySelector<HTMLElement>("[data-installed-font-list]")!;
  const buttons = fonts.filter(font => font.label.toLocaleLowerCase().includes(query)).map((font, index) => {
    const button = input.ownerDocument.createElement("button");
    button.type = "button";
    button.className = "installed-font-option";
    button.dataset.action = "choose-interface-font";
    button.dataset.interfaceFont = font.id;
    button.tabIndex = index === 0 ? 0 : -1;
    button.textContent = font.label;
    button.setAttribute("aria-pressed", String(font.id === current));
    return button;
  });
  list.replaceChildren(...buttons);
  list.scrollTop = 0;
  panel.querySelector("[data-installed-font-status]")!.textContent = buttons.length ? "" : query ? "No matching fonts." : "No installed fonts found.";
}

export async function toggleInstalledFonts(button: HTMLElement): Promise<void> {
  const panel = button.closest(".settings-row")?.querySelector<HTMLElement>("[data-installed-fonts]");
  if (!panel) return;
  panel.hidden = !panel.hidden;
  button.setAttribute("aria-expanded", String(!panel.hidden));
  if (panel.hidden) {
    button.focus({ preventScroll: true });
    return;
  }
  const input = panel.querySelector<HTMLInputElement>("[data-installed-font-search]")!;
  input.focus();
  if (loadedFonts.has(panel)) {
    updateInstalledFontList(input);
    return;
  }
  if (loadingFonts.has(panel)) return;
  loadingFonts.add(panel);
  const status = panel.querySelector("[data-installed-font-status]")!;
  status.textContent = "Finding installed fonts…";
  try {
    const names = await invoke<string[]>("list_interface_fonts");
    if (!panel.isConnected) return;
    const fonts = new Map<string, InstalledInterfaceFont>();
    for (const name of names) {
      const font = installedInterfaceFont(name);
      if (font) fonts.set(font.label.toLocaleLowerCase(), font);
    }
    loadedFonts.set(panel, [...fonts.values()].sort((a, b) => a.label.localeCompare(b.label)));
    updateInstalledFontList(input);
  } catch (error) {
    status.textContent = `Could not list installed fonts. ${String(error)}`;
  } finally {
    loadingFonts.delete(panel);
  }
}

export function moveInstalledFontFocus(event: KeyboardEvent): boolean {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  const target = event.target as HTMLElement;
  const panel = target.closest("[data-installed-fonts]");
  if (!panel || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return false;
  const options = [...panel.querySelectorAll<HTMLButtonElement>(".installed-font-option")];
  const index = options.indexOf(target as HTMLButtonElement);
  const search = panel.querySelector<HTMLInputElement>("[data-installed-font-search]");
  if (target === search && event.key !== "ArrowDown") return false;
  const next = event.key === "Home" ? options[0] : event.key === "End" ? options.at(-1)
    : event.key === "ArrowUp" ? options[index - 1] ?? search : options[index + 1];
  if (!next) return false;
  event.preventDefault();
  next.focus();
  return true;
}
