/** The alert dialog, when present, sits above the ordinary modal. */
function activeModal(root: HTMLElement): HTMLElement | undefined {
  return [...root.querySelectorAll<HTMLElement>('.modal[role="dialog"], .modal[role="alertdialog"]')].at(-1);
}

function visible(element: HTMLElement, modal: HTMLElement): boolean {
  for (let current: HTMLElement | null = element; current; current = current.parentElement) {
    if (current.hidden || current.hasAttribute("inert") || current.getAttribute("aria-hidden") === "true") return false;
    const style = current.ownerDocument.defaultView?.getComputedStyle(current);
    if (style?.display === "none" || style?.visibility === "hidden") return false;
    if (current.tagName === "DETAILS" && !current.hasAttribute("open")) {
      const summary = current.querySelector(":scope > summary");
      if (!summary?.contains(element)) return false;
    }
    if (current === modal) break;
  }
  return true;
}

const controlSelector = 'button, a[href], input, select, textarea, summary, [tabindex], [contenteditable="true"]';

function isFocusable(element: HTMLElement, modal: HTMLElement): boolean {
  return element.tabIndex >= 0 && !element.matches(":disabled") && !element.classList.contains("native-select-source") && visible(element, modal);
}

function edgeControl(modal: HTMLElement, last = false): HTMLElement | undefined {
  const controls = modal.querySelectorAll<HTMLElement>(controlSelector);
  for (let index = last ? controls.length - 1 : 0; index >= 0 && index < controls.length; index += last ? -1 : 1) {
    if (isFocusable(controls[index], modal)) return controls[index];
  }
}

/** Runs after a redraw, including dialogs without an explicit autofocus field. */
export function focusModal(root: HTMLElement, previousFocus?: Element | null): void {
  const modal = activeModal(root);
  if (!modal) return;
  if (previousFocus?.isConnected && modal.contains(previousFocus) && visible(previousFocus as HTMLElement, modal)) {
    (previousFocus as HTMLElement).focus({ preventScroll: true });
    return;
  }
  if (modal.contains(root.ownerDocument.activeElement)) return;
  const autofocus = [...modal.querySelectorAll<HTMLElement>("[autofocus]")]
    .find(element => element.matches(controlSelector) && isFocusable(element, modal));
  const target = autofocus ?? edgeControl(modal) ?? modal;
  if (target === modal) modal.tabIndex = -1;
  target.focus({ preventScroll: true });
}

/** Prevent programmatic terminal focus from taking typing out of an open dialog. */
export function containModalFocus(root: HTMLElement, event: FocusEvent): void {
  const modal = activeModal(root);
  if (modal && !modal.contains(event.target as Node)) focusModal(root);
}

export function handleModalKeydown(root: HTMLElement, event: KeyboardEvent): boolean {
  const modal = activeModal(root);
  if (!modal) return false;
  const outside = !modal.contains(event.target as Node);
  if (event.key !== "Tab" && !outside) return false;
  const focused = root.ownerDocument.activeElement as HTMLElement | null;
  const wrap = event.key === "Tab" && (outside || !focused?.matches(controlSelector)
    || !isFocusable(focused, modal) || focused === edgeControl(modal, !event.shiftKey));
  if (!outside && !wrap) return false;
  event.preventDefault();
  event.stopPropagation();
  const target = wrap ? edgeControl(modal, event.shiftKey) : undefined;
  if (target) target.focus();
  else focusModal(root);
  return true;
}

/** Retain live form controls, including auth choices, instead of copying secrets into state. */
export function restoreConnectionForm(root: HTMLElement, previous: HTMLFormElement | null): void {
  const kind = previous?.dataset.form;
  if (kind !== "server" && kind !== "ssh-password" && kind !== "ssh-import" && kind !== "command" && kind !== "script-run" && kind !== "snippet" && kind !== "tailscale-import") return;
  const next = root.querySelector<HTMLFormElement>(`form[data-form="${kind}"]`);
  if (previous && next && previous.dataset.connectionId === next.dataset.connectionId) next.replaceWith(previous);
}
