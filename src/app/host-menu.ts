export function installHostContextMenus(
  root: HTMLElement,
  show: (host: HTMLElement, position?: { x: number; y: number }) => void,
): void {
  let contextCard: Element | null = null;
  const hostAt = (event: Event) => root.querySelector("[data-backdrop], [data-app-dialog]") ? null
    : (event.target as Element).closest<HTMLElement>(".host-card, .host-card-actions, .server-item[data-server-id]");

  root.addEventListener("contextmenu", event => {
    const host = hostAt(event);
    if (!host) return;
    event.preventDefault();
    contextCard = host.closest(".host-card-entry");
    show(host, event.button === 2 ? { x: event.clientX, y: event.clientY } : undefined);
  });
  root.addEventListener("keydown", event => {
    if (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return;
    const host = hostAt(event);
    if (!host) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    show(host);
  }, true);

  root.addEventListener("pointerdown", event => {
    if (event.button === 0) contextCard = null;
  }, true);
  root.addEventListener("click", event => {
    // Account for webviews that emit a compatibility click after a secondary press.
    if (event.detail === 0 || !contextCard?.contains(event.target as Node)) return;
    contextCard = null;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
}
