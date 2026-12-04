import { CONNECTION_SIDEBAR_WIDTH } from "./config.ts";

export interface SidebarLayoutConfig { sidebarWidth: number; sidebarCollapsed: boolean }
interface Preference { width: number; collapsed: boolean }
interface LayoutOptions { persist(key: string, value: string): Promise<void>; error(error: unknown): void }
interface Gesture { original: number; start: number; width: number; maximum: number; pointer?: number }

const COMPACT_WIDTH = 48;
const COMPACT_BREAKPOINT = 800;
const LIBRARY_WIDTH = 164;
const MIN_WORKSPACE_WIDTH = 320;

export function sidebarSeparator(): string {
  return '<div class="sidebar-resizer" data-sidebar-resize="connections" role="separator" tabindex="0" aria-orientation="vertical" aria-label="Connections width" aria-controls="connections-sidebar" title="Drag to resize. Use arrow keys to adjust or double-click to reset."></div>';
}

/** Resize gestures update a grid track without rebuilding the workspace or terminal. */
export class SidebarLayout {
  private preference: Preference = { width: CONNECTION_SIDEBAR_WIDTH.default, collapsed: false };
  private durable = { ...this.preference };
  private pending = new Map<keyof Preference, object>();
  private overlay = false;
  private gesture?: Gesture;
  private frame?: number;

  private root: HTMLElement;
  private options: LayoutOptions;

  constructor(root: HTMLElement, options: LayoutOptions) {
    this.root = root;
    this.options = options;
    const view = root.ownerDocument.defaultView!;
    root.addEventListener("click", event => {
      const target = event.target as Element;
      if (target.closest("[data-sidebar-toggle]")) this.toggle();
      else if (target.closest("[data-sidebar-reset]")) this.reset();
      else if (target.closest("[data-sidebar-search]")) this.search();
      else if (this.overlay && target.closest(".server-item") && !target.closest("button")) this.dismissOverlay();
    });
    root.ownerDocument.addEventListener("pointerdown", event => {
      if (this.overlay && !(event.target as Element).closest(".server-rail, .workspace-menu")) this.dismissOverlay();
    }, true);
    root.addEventListener("dblclick", event => {
      if ((event.target as Element).closest("[data-sidebar-resize]")) this.reset();
    });
    root.addEventListener("pointerdown", event => {
      const handle = (event.target as Element).closest<HTMLElement>("[data-sidebar-resize]");
      if (!handle || event.button !== 0 || event.isPrimary === false || handle.tabIndex < 0) return;
      event.preventDefault();
      this.cancel();
      const { width, maximum } = this.measure();
      this.gesture = { original: this.preference.width, start: event.clientX, width, maximum, pointer: event.pointerId };
      root.setPointerCapture(event.pointerId);
      root.dataset.sidebarResizing = "true";
      handle.focus({ preventScroll: true });
    });
    root.addEventListener("pointermove", event => {
      const gesture = this.gesture;
      if (gesture?.pointer !== event.pointerId) return;
      event.preventDefault();
      this.resize(gesture.width + event.clientX - gesture.start, true);
    });
    view.addEventListener("pointerup", event => { if (this.gesture?.pointer === event.pointerId) this.finish(); }, true);
    view.addEventListener("pointercancel", event => { if (this.gesture?.pointer === event.pointerId) this.cancel(); }, true);
    root.addEventListener("lostpointercapture", event => { if (this.gesture?.pointer === event.pointerId) this.cancel(); });
    root.addEventListener("keydown", event => {
      const target = event.target as Element;
      if (event.key === "Escape" && (this.gesture || this.overlay && target.closest(".server-rail"))) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (this.gesture) this.cancel(); else this.dismissOverlay();
        return;
      }
      const handle = target.closest<HTMLElement>("[data-sidebar-resize]");
      if (!handle || handle.tabIndex < 0 || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const { width, maximum } = this.measure();
      this.gesture ??= { original: this.preference.width, start: 0, width, maximum };
      const delta = (event.key === "ArrowRight" ? 1 : -1) * (event.shiftKey ? 40 : 10);
      this.resize(event.key === "Home" ? CONNECTION_SIDEBAR_WIDTH.min : event.key === "End" ? this.gesture.maximum : width + delta);
    }, true);
    root.addEventListener("keyup", event => {
      if (this.gesture?.pointer === undefined && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) this.finish();
    });
    root.addEventListener("focusout", () => { if (this.gesture?.pointer === undefined) this.cancel(); });
    view.addEventListener("blur", () => this.cancel());
    view.addEventListener("resize", () => { this.cancel(); this.sync(); });
    if (typeof view.ResizeObserver !== "undefined") new view.ResizeObserver(() => this.sync()).observe(root);
  }

  setConfig(config: SidebarLayoutConfig): void {
    if (!this.gesture && !this.pending.has("width")) this.preference.width = this.durable.width = config.sidebarWidth;
    if (!this.pending.has("collapsed")) this.preference.collapsed = this.durable.collapsed = config.sidebarCollapsed;
    this.sync();
  }

  private measure(): { width: number; maximum: number; narrow: boolean; library: boolean; dockTransfers: boolean } {
    const viewport = this.root.ownerDocument.defaultView!.innerWidth;
    const narrow = viewport <= COMPACT_BREAKPOINT;
    const library = Boolean(this.root.querySelector(".library-shell"));
    const maximum = Math.min(CONNECTION_SIDEBAR_WIDTH.max, Math.max(CONNECTION_SIDEBAR_WIDTH.min, viewport - MIN_WORKSPACE_WIDTH));
    const width = narrow ? COMPACT_WIDTH : library ? LIBRARY_WIDTH : this.preference.collapsed ? COMPACT_WIDTH : Math.min(this.preference.width, maximum);
    return { width, maximum, narrow, library, dockTransfers: !narrow && viewport - width >= 880 };
  }

  sync(): void {
    const shell = this.root.querySelector<HTMLElement>(".app-shell");
    const panel = shell?.querySelector<HTMLElement>(".server-rail");
    if (!shell || !panel) return;
    const { width, maximum, narrow, library, dockTransfers } = this.measure();
    if (!narrow && !library) this.overlay = false;
    const compact = width === COMPACT_WIDTH && !this.overlay;
    const showTree = this.overlay || (!compact && !library);
    const resize = showTree && !this.overlay;
    const attribute = (element: Element, name: string, value: string) => {
      if (element.getAttribute(name) !== value) element.setAttribute(name, value);
    };
    if (shell.style.getPropertyValue("--connections-width") !== `${width}px`) shell.style.setProperty("--connections-width", `${width}px`);
    attribute(shell, "data-dock-transfers", String(dockTransfers));
    attribute(panel, "data-compact", String(compact));
    attribute(panel, "data-overlay", String(this.overlay));
    const showCompact = !library && compact;
    panel.querySelectorAll<HTMLElement>("[data-sidebar-expanded]").forEach(element => { if (element.hidden === showTree) element.hidden = !showTree; });
    panel.querySelectorAll<HTMLElement>("[data-sidebar-compact]").forEach(element => { if (element.hidden === showCompact) element.hidden = !showCompact; });
    const management = panel.querySelector<HTMLElement>("[data-library-rail]");
    const showManagement = library && !this.overlay;
    if (management && management.hidden === showManagement) management.hidden = !showManagement;
    const toggles = [...panel.querySelectorAll<HTMLButtonElement>("[data-sidebar-toggle]")];
    for (const toggle of toggles) {
      const label = `${compact ? "Expand" : "Collapse"} connections`;
      attribute(toggle, "aria-expanded", String(!compact));
      attribute(toggle, "aria-label", label);
      attribute(toggle, "title", label);
    }
    const handle = panel.querySelector<HTMLElement>("[data-sidebar-resize]")!;
    if (handle.tabIndex !== (resize ? 0 : -1)) handle.tabIndex = resize ? 0 : -1;
    if (handle.hidden === resize) handle.hidden = !resize;
    attribute(handle, "aria-valuemin", String(CONNECTION_SIDEBAR_WIDTH.min));
    attribute(handle, "aria-valuemax", String(maximum));
    attribute(handle, "aria-valuenow", String(width));
    attribute(handle, "aria-valuetext", `${width} pixels`);
    const active = this.root.ownerDocument.activeElement;
    if (active && panel.contains(active) && active.closest("[hidden]")) {
      const next = library && !this.overlay ? management?.querySelector<HTMLElement>("[data-sidebar-search]") : toggles.find(toggle => !toggle.closest("[hidden]"));
      next?.focus({ preventScroll: true });
    }
  }

  toggle(): void {
    this.cancel();
    const { narrow, library } = this.measure();
    if (narrow || library) {
      if (this.overlay) this.dismissOverlay(); else this.search();
    } else {
      this.preference.collapsed = !this.preference.collapsed;
      this.sync();
      this.save("collapsed", this.preference.collapsed);
    }
  }

  search(): void {
    this.cancel();
    const { narrow, library } = this.measure();
    if (narrow || library) this.overlay = true;
    else if (this.preference.collapsed) {
      this.preference.collapsed = false;
      this.save("collapsed", false);
    }
    this.sync();
    this.root.querySelector<HTMLInputElement>('[data-field="server-search"]')?.focus({ preventScroll: true });
  }

  dismissOverlay(): void {
    if (!this.overlay) return;
    this.overlay = false;
    this.sync();
  }

  private reset(): void {
    this.cancel();
    this.preference.width = CONNECTION_SIDEBAR_WIDTH.default;
    this.sync();
    this.save("width", this.preference.width);
  }

  private resize(width: number, deferred = false): void {
    this.preference.width = Math.round(Math.max(CONNECTION_SIDEBAR_WIDTH.min, Math.min(this.gesture!.maximum, width)));
    if (!deferred) this.sync();
    else if (this.frame === undefined) this.frame = this.root.ownerDocument.defaultView!.requestAnimationFrame(() => { this.frame = undefined; this.sync(); });
  }

  private discardFrame(): void {
    if (this.frame === undefined) return;
    this.root.ownerDocument.defaultView!.cancelAnimationFrame(this.frame);
    this.frame = undefined;
  }

  private finish(): void {
    const gesture = this.gesture;
    if (!gesture) return;
    this.discardFrame();
    this.sync();
    this.release();
    if (this.preference.width !== gesture.original) this.save("width", this.preference.width);
  }

  private cancel(): void {
    const gesture = this.gesture;
    if (!gesture) return;
    this.discardFrame();
    this.preference.width = gesture.original;
    this.release();
    this.sync();
  }

  private release(): void {
    const pointer = this.gesture?.pointer;
    this.gesture = undefined;
    delete this.root.dataset.sidebarResizing;
    if (pointer !== undefined && this.root.hasPointerCapture(pointer)) this.root.releasePointerCapture(pointer);
  }

  private save<Key extends keyof Preference>(key: Key, value: Preference[Key]): void {
    const token = {};
    this.pending.set(key, token);
    void this.options.persist(`sidebar-${key}`, String(value)).then(() => {
      this.durable[key] = value;
    }).catch(error => {
      if (this.pending.get(key) === token && (key !== "width" || !this.gesture)) {
        this.preference[key] = this.durable[key];
        this.sync();
      }
      this.options.error(error);
    }).finally(() => { if (this.pending.get(key) === token) this.pending.delete(key); });
  }
}

const layouts = new WeakMap<HTMLElement, SidebarLayout>();
export function installSidebarLayout(root: HTMLElement, options: LayoutOptions): void { layouts.set(root, new SidebarLayout(root, options)); }
export function applySidebarLayout(root: HTMLElement): void { layouts.get(root)?.sync(); }
export function configureSidebarLayout(root: HTMLElement, config: SidebarLayoutConfig): void { layouts.get(root)?.setConfig(config); }
export function searchConnections(root: HTMLElement): void { layouts.get(root)?.search(); }
export function closeConnectionsOverlay(root: HTMLElement): void { layouts.get(root)?.dismissOverlay(); }
