import { icon } from "../icons.ts";
import { escapeHtml } from "./format.ts";

export function workspaceMenu(label: string, glyph: string, items: string | null, text = "", className = "icon-button"): string {
  return `<span class="workspace-menu-anchor"><button type="button" class="${className}" data-workspace-menu aria-expanded="false" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">${icon(glyph)}${text ? `<span>${escapeHtml(text)}</span>${icon("down")}` : ""}</button>${items === null ? "" : `<template>${items}</template>`}</span>`;
}

export function workspaceMenuItem(label: string, glyph: string, attributes: string, reason?: string): string {
  return `<button type="button" class="workspace-menu-item" ${attributes}${reason ? ' aria-disabled="true"' : ""}>${icon(glyph)}<span>${escapeHtml(label)}${reason ? `<small>${escapeHtml(reason)}</small>` : ""}</span></button>`;
}

export function installWorkspaceMenus(root: HTMLElement, itemsForRow: (button: HTMLButtonElement) => string | undefined): void {
  let trigger: HTMLButtonElement | undefined;
  let panel: HTMLElement | undefined;
  const document = root.ownerDocument;

  function close(restore = false): void {
    trigger?.setAttribute("aria-expanded", "false");
    panel?.remove();
    if (restore && trigger?.isConnected) trigger.focus({ preventScroll: true });
    trigger = undefined;
    panel = undefined;
  }

  root.addEventListener("click", event => {
    const target = event.target as Element;
    const button = target.closest<HTMLButtonElement>("[data-workspace-menu]");
    if (button) {
      event.stopImmediatePropagation();
      const alreadyOpen = button === trigger;
      close(alreadyOpen);
      if (alreadyOpen) return;
      const template = button.nextElementSibling as HTMLTemplateElement | null;
      const items = template ? undefined : itemsForRow(button);
      if (!template && !items) return;
      panel = document.createElement("div");
      panel.className = "workspace-menu";
      panel.setAttribute("role", "group");
      panel.setAttribute("aria-label", button.getAttribute("aria-label")!);
      if (template) panel.append(template.content.cloneNode(true));
      else panel.innerHTML = items!;
      root.append(panel);
      const box = button.getBoundingClientRect();
      const maxX = document.documentElement.clientWidth - panel.offsetWidth - 8;
      const maxY = document.documentElement.clientHeight - panel.offsetHeight - 8;
      panel.style.left = `${Math.max(8, Math.min(box.left, maxX))}px`;
      panel.style.top = `${Math.max(8, Math.min(box.bottom + 5, maxY))}px`;
      trigger = button;
      button.setAttribute("aria-expanded", "true");
      panel.querySelector("button")?.focus({ preventScroll: true });
    } else if (panel?.contains(target)) {
      if (target.closest('[aria-disabled="true"]')) {
        event.stopImmediatePropagation();
        return;
      }
      if (target.closest("button")) close(true);
    } else if (panel) close();
  }, true);
  root.addEventListener("workspace-menu-reset", () => close());
  root.addEventListener("keydown", event => {
    if (!panel?.isConnected) { close(); return; }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation();
      close(true);
    } else if (event.key === "Tab" && panel.contains(document.activeElement)) {
      close(true);
    } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) && panel.contains(document.activeElement)) {
      event.preventDefault();
      const items = [...panel.querySelectorAll("button")];
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
    }
  }, true);
  document.defaultView?.addEventListener("resize", () => close(true));
}
