import { CONNECTION_SIDEBAR_HEIGHT, CONNECTION_SIDEBAR_WIDTH } from "./config.ts";

export interface SidebarLayoutConfig { sidebarWidth: number; sidebarCollapsed: boolean; sidebarConnectionsHeight?: number; sidebarTreeCollapsed?: boolean }
interface Preference { width: number; collapsed: boolean; height: number; tree: boolean }
type Size = "width" | "height";
interface LayoutOptions { persist(key: string, value: string): Promise<void>; error(error: unknown): void; onTreeVisibilityChange?(visible: boolean, scrollTop?: number): void }
interface Gesture { key: Size; original: number; start: number; size: number; maximum: number; pointer?: number }
const limits = { width: CONNECTION_SIDEBAR_WIDTH, height: CONNECTION_SIDEBAR_HEIGHT };
const preferenceKeys = { width: "sidebar-width", collapsed: "sidebar-collapsed", height: "sidebar-connections-height", tree: "sidebar-tree-collapsed" };

const COMPACT_WIDTH = 48;
const COMPACT_BREAKPOINT = 800;
const LIBRARY_WIDTH = 164;
const MIN_WORKSPACE_WIDTH = 320;

export function sidebarSeparator(axis: Size = "width"): string {
  const horizontal = axis === "height";
  return `<div class="sidebar-resizer" data-sidebar-resize="${horizontal ? "height" : "connections"}" role="separator" tabindex="0" aria-orientation="${horizontal ? "horizontal" : "vertical"}" aria-label="Connections ${axis}" aria-controls="${horizontal ? "connections-tree" : "connections-sidebar"}" title="Drag to resize. Use arrow keys to adjust or double-click to reset."></div>`;
}

/** Resize gestures update a grid track without rebuilding the workspace or terminal. */
export class SidebarLayout {
  private preference: Preference = { width: limits.width.default, collapsed: false, height: limits.height.default, tree: false };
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
      else if (target.closest("[data-sidebar-tree-toggle]")) this.toggleTree();
      else if (target.closest("[data-sidebar-reset]")) this.reset();
      else if (target.closest("[data-sidebar-search]")) this.search();
      else if (this.overlay && target.closest(".server-item") && !target.closest("button")) this.dismissOverlay();
    });
    root.ownerDocument.addEventListener("pointerdown", event => {
      if (this.overlay && !(event.target as Element).closest(".server-rail, .workspace-menu")) this.dismissOverlay();
    }, true);
    root.addEventListener("dblclick", event => {
      const handle = (event.target as Element).closest<HTMLElement>("[data-sidebar-resize]");
      if (handle) this.reset(handle.dataset.sidebarResize === "height" ? "height" : "width");
    });
    root.addEventListener("pointerdown", event => {
      const handle = (event.target as Element).closest<HTMLElement>("[data-sidebar-resize]");
      if (!handle || event.button !== 0 || event.isPrimary === false || handle.tabIndex < 0) return;
      event.preventDefault();
      this.cancel();
      const key = handle.dataset.sidebarResize === "height" ? "height" : "width";
      const { size, maximum } = this.measureSize(key);
      this.gesture = { key, original: this.preference[key], start: key === "height" ? event.clientY : event.clientX, size, maximum, pointer: event.pointerId };
      root.setPointerCapture(event.pointerId);
      root.dataset.sidebarResizing = key === "height" ? "row" : "true";
      handle.focus({ preventScroll: true });
    });
    root.addEventListener("pointermove", event => {
      const gesture = this.gesture;
      if (gesture?.pointer !== event.pointerId) return;
      event.preventDefault();
      this.resize(gesture.size + (gesture.key === "height" ? event.clientY : event.clientX) - gesture.start, true);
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
      const key = handle?.dataset.sidebarResize === "height" ? "height" : "width";
      const [decrease, increase] = key === "height" ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
      if (!handle || handle.tabIndex < 0 || ![decrease, increase, "Home", "End"].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const { size, maximum } = this.measureSize(key);
      this.gesture ??= { key, original: this.preference[key], start: 0, size, maximum };
      const delta = (event.key === increase ? 1 : -1) * (event.shiftKey ? 40 : 10);
      this.resize(event.key === "Home" ? limits[key].min : event.key === "End" ? this.gesture.maximum : size + delta);
    }, true);
    root.addEventListener("keyup", event => {
      if (this.gesture?.pointer === undefined && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) this.finish();
    });
    root.addEventListener("focusout", () => { if (this.gesture?.pointer === undefined) this.cancel(); });
    view.addEventListener("blur", () => this.cancel());
    view.addEventListener("resize", () => { this.cancel(); this.sync(); });
    if (typeof view.ResizeObserver !== "undefined") new view.ResizeObserver(() => this.sync()).observe(root);
  }

  setConfig(config: SidebarLayoutConfig): void {
    const values = { width: config.sidebarWidth, collapsed: config.sidebarCollapsed, height: config.sidebarConnectionsHeight ?? limits.height.default, tree: config.sidebarTreeCollapsed ?? false };
    for (const key of ["width", "height"] as const) {
      if (this.gesture?.key !== key && !this.pending.has(key)) this.preference[key] = this.durable[key] = values[key];
    }
    for (const key of ["collapsed", "tree"] as const) {
      if (!this.pending.has(key)) this.preference[key] = this.durable[key] = values[key];
    }
    this.sync();
  }

  private measureSize(key: Size): { size: number; maximum: number } {
    if (key === "width") {
      const { width, maximum } = this.measure();
      return { size: width, maximum };
    }
    const section = this.root.querySelector<HTMLElement>(".server-section");
    const flyout = section?.parentElement;
    const footer = flyout?.querySelector<HTMLElement>(".server-rail-foot");
    const available = flyout?.clientHeight ?? 0;
    const navigation = footer?.querySelector<HTMLElement>(".rail-links")?.offsetHeight ?? 0;
    const controls = footer?.querySelector<HTMLElement>(".rail-foot-controls")?.offsetHeight ?? 0;
    const reserve = Math.min(navigation + controls + 12, Math.floor(available * .68));
    const maximum = Math.min(limits.height.max, Math.max(limits.height.min, available - reserve - 24));
    return { size: section?.offsetHeight || Math.min(this.preference.height, maximum), maximum };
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
    const treeCollapsed = this.preference.tree && !this.overlay;
    const treeVisible = String(showTree && !treeCollapsed);
    const previousScroll = treeVisible === "false" && panel.dataset.treeVisible === "true"
      ? panel.querySelector<HTMLElement>(".server-list")?.scrollTop : undefined;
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
    const handle = panel.querySelector<HTMLElement>('[data-sidebar-resize="connections"]')!;
    if (handle.tabIndex !== (resize ? 0 : -1)) handle.tabIndex = resize ? 0 : -1;
    if (handle.hidden === resize) handle.hidden = !resize;
    attribute(handle, "aria-valuemin", String(CONNECTION_SIDEBAR_WIDTH.min));
    attribute(handle, "aria-valuemax", String(maximum));
    attribute(handle, "aria-valuenow", String(width));
    attribute(handle, "aria-valuetext", `${width} pixels`);
    const tree = panel.querySelector<HTMLElement>("#connections-tree");
    const treeToggle = panel.querySelector<HTMLButtonElement>("[data-sidebar-tree-toggle]");
    const divider = panel.querySelector<HTMLElement>('[data-sidebar-resize="height"]');
    if (tree && treeToggle && divider) {
      tree.hidden = treeCollapsed;
      divider.hidden = !showTree || treeCollapsed;
      divider.tabIndex = divider.hidden ? -1 : 0;
      attribute(panel, "data-tree-collapsed", String(treeCollapsed));
      attribute(treeToggle, "aria-expanded", String(!treeCollapsed));
      attribute(treeToggle, "aria-label", treeCollapsed ? "Show connection list" : "Hide connection list");
      attribute(treeToggle, "title", treeToggle.getAttribute("aria-label")!);
      const height = `${this.preference.height}px`;
      if (panel.style.getPropertyValue("--connections-height") !== height) panel.style.setProperty("--connections-height", height);
      const maximum = divider.hidden ? limits.height.max : this.gesture?.key === "height" ? this.gesture.maximum : this.measureSize("height").maximum;
      attribute(divider, "aria-valuemin", String(limits.height.min));
      attribute(divider, "aria-valuemax", String(maximum));
      attribute(divider, "aria-valuenow", String(Math.min(this.preference.height, maximum)));
    }
    const active = this.root.ownerDocument.activeElement;
    if (active && panel.contains(active) && active.closest("[hidden]")) {
      const next = library && !this.overlay ? management?.querySelector<HTMLElement>("[data-sidebar-search]") : showTree && treeCollapsed && treeToggle ? treeToggle : toggles.find(toggle => !toggle.closest("[hidden]"));
      next?.focus({ preventScroll: true });
    }
    if (panel.dataset.treeVisible !== treeVisible) {
      panel.dataset.treeVisible = treeVisible;
      this.options.onTreeVisibilityChange?.(treeVisible === "true", previousScroll);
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

  private toggleTree(): void {
    if (this.overlay) { this.dismissOverlay(); return; }
    this.cancel();
    this.preference.tree = !this.preference.tree;
    this.sync();
    this.save("tree", this.preference.tree);
  }

  search(): void {
    this.cancel();
    const { narrow, library } = this.measure();
    if (narrow || library) this.overlay = true;
    else if (this.preference.collapsed) {
      this.preference.collapsed = false;
      this.save("collapsed", false);
    }
    if (!this.overlay && this.preference.tree) {
      this.preference.tree = false;
      this.save("tree", false);
    }
    this.sync();
    this.root.querySelector<HTMLInputElement>('[data-field="server-search"]')?.focus({ preventScroll: true });
  }

  dismissOverlay(): void {
    if (!this.overlay) return;
    this.overlay = false;
    this.sync();
  }

  private reset(key: Size = "width"): void {
    this.cancel();
    this.preference[key] = limits[key].default;
    this.sync();
    this.save(key, this.preference[key]);
  }

  private resize(size: number, deferred = false): void {
    const { key, maximum } = this.gesture!;
    this.preference[key] = Math.round(Math.max(limits[key].min, Math.min(maximum, size)));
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
    if (this.preference[gesture.key] !== gesture.original) this.save(gesture.key, this.preference[gesture.key]);
  }

  private cancel(): void {
    const gesture = this.gesture;
    if (!gesture) return;
    this.discardFrame();
    this.preference[gesture.key] = gesture.original;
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
    void this.options.persist(preferenceKeys[key], String(value)).then(() => {
      this.durable[key] = value;
    }).catch(error => {
      if (this.pending.get(key) === token && this.gesture?.key !== key) {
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
