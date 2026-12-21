import { icon } from "../icons.ts";
import { escapeHtml } from "./format.ts";

export function workspaceMenu(label: string, glyph: string, items: string | null, text = "", className = "icon-button"): string {
  return `<span class="workspace-menu-anchor"><button type="button" class="${className}" data-workspace-menu aria-expanded="false" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">${icon(glyph)}${text ? `<span>${escapeHtml(text)}</span>${icon("down")}` : ""}</button>${items === null ? "" : `<template>${items}</template>`}</span>`;
}

export function workspaceMenuItem(label: string, glyph: string, attributes: string, reason?: string): string {
  return `<button type="button" class="workspace-menu-item" ${attributes}${reason ? ' aria-disabled="true"' : ""}>${icon(glyph)}<span>${escapeHtml(label)}${reason ? `<small>${escapeHtml(reason)}</small>` : ""}</span></button>`;
}

export type OpenContextMenu = (anchor: HTMLElement, items: string, label: string, position?: { x: number; y: number }) => void;

const NAVIGATION_MENU = ".workspace-nav button[data-workspace-menu]";

export function workspaceNavigationMenuState(root: HTMLElement) {
  const focused = root.ownerDocument.activeElement;
  const focusedTrigger = focused?.closest(NAVIGATION_MENU);
  if (focusedTrigger && root.contains(focusedTrigger)) {
    return { label: focusedTrigger.getAttribute("aria-label"), index: -1, scrollTop: 0 };
  }
  const trigger = root.querySelector(`${NAVIGATION_MENU}[aria-expanded="true"]`);
  const panel = root.querySelector<HTMLElement>(".workspace-menu");
  if (!trigger || !panel) return;
  const index = [...panel.querySelectorAll("button")].findIndex(button => button === focused);
  if (index >= 0) return { label: trigger.getAttribute("aria-label"), index, scrollTop: panel.scrollTop };
}

export function restoreWorkspaceNavigationMenu(root: HTMLElement, menu: ReturnType<typeof workspaceNavigationMenuState>): void {
  if (!menu) return;
  const trigger = [...root.querySelectorAll<HTMLButtonElement>(NAVIGATION_MENU)].find(button => button.getAttribute("aria-label") === menu.label);
  if (!trigger?.getClientRects().length || trigger.disabled) return;
  if (menu.index < 0) {
    trigger.focus({ preventScroll: true });
    return;
  }
  trigger.click();
  const panel = root.querySelector<HTMLElement>(".workspace-menu");
  const item = panel?.querySelectorAll<HTMLButtonElement>("button")[menu.index];
  if (item && !item.disabled && item.getAttribute("aria-disabled") !== "true") item.focus({ preventScroll: true });
  if (panel) panel.scrollTop = menu.scrollTop;
}

export function installWorkspaceMenus(root: HTMLElement, itemsForButton: (button: HTMLButtonElement) => string | undefined): OpenContextMenu {
  let trigger: HTMLElement | undefined;
  let panel: HTMLElement | undefined;
  let contextAnchor: HTMLElement | undefined;
  const document = root.ownerDocument;

  function close(restore = false): void {
    panel?.remove();
    if (trigger?.hasAttribute("aria-expanded")) trigger.setAttribute("aria-expanded", "false");
    if (restore && trigger?.isConnected) trigger.focus({ preventScroll: true });
    trigger = undefined;
    panel = undefined;
    contextAnchor = undefined;
  }

  function show(anchor: HTMLElement, items: string | DocumentFragment, label: string, isMenu: boolean, position?: { x: number; y: number }): void {
    close();
    panel = document.createElement("div");
    panel.className = isMenu ? "workspace-menu tab-actions-menu" : "workspace-menu";
    panel.setAttribute("role", isMenu ? "menu" : "group");
    panel.setAttribute("aria-label", label);
    if (typeof items === "string") panel.innerHTML = items;
    else panel.append(items);
    root.append(panel);
    const box = anchor.getBoundingClientRect();
    const maxX = document.documentElement.clientWidth - panel.offsetWidth - 8;
    const maxY = document.documentElement.clientHeight - panel.offsetHeight - 8;
    const below = box.bottom + 5;
    const top = position?.y ?? (below > maxY && box.top - panel.offsetHeight - 5 >= 8 ? box.top - panel.offsetHeight - 5 : below);
    panel.style.left = `${Math.max(8, Math.min(position?.x ?? box.left, maxX))}px`;
    panel.style.top = `${Math.max(8, Math.min(top, maxY))}px`;
    trigger = anchor;
    if (position) contextAnchor = anchor;
    if (trigger.hasAttribute("aria-expanded")) trigger.setAttribute("aria-expanded", "true");
    panel.querySelector<HTMLElement>('button:not(:disabled):not([aria-disabled="true"])')?.focus({ preventScroll: true });
  }

  root.addEventListener("pointerdown", event => {
    if (event.button === 0) contextAnchor = undefined;
  }, true);
  root.addEventListener("click", event => {
    const target = event.target as Element;
    // Some webviews emit a compatibility click after the secondary press.
    if (contextAnchor?.contains(target)) {
      contextAnchor = undefined;
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const button = target.closest<HTMLButtonElement>("[data-workspace-menu]");
    if (button) {
      event.stopImmediatePropagation();
      const alreadyOpen = button === trigger;
      if (alreadyOpen) { close(true); return; }
      const template = button.nextElementSibling as HTMLTemplateElement | null;
      const items = template?.tagName === "TEMPLATE" ? template.content.cloneNode(true) as DocumentFragment : itemsForButton(button);
      if (items) show(button, items, button.getAttribute("aria-label")!, button.hasAttribute("data-tab-actions"));
      else close();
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
      const items = [...panel.querySelectorAll<HTMLButtonElement>("button:not(:disabled):not([aria-disabled='true'])")];
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
    }
  }, true);
  document.defaultView?.addEventListener("resize", () => close(true));
  return (anchor, items, label, position) => show(anchor, items, label, true, position);
}
