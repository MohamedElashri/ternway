import { readText, writeText } from "./clipboard";
import { runAction } from "./events";
import { setError } from "./session";
import { shutdownFrozen } from "./shutdown-freeze";
import { quickMode, state } from "./state";
import { runTerminalAction } from "./terminal";
import { selectLocalWorkspace } from "./workspace";

const editActions = ["undo", "redo", "cut", "copy", "paste", "select-all"] as const;
type EditAction = typeof editActions[number];

const workspaceActions = new Map([
  ["menu-settings", "credential-settings"], ["menu-about", "show-about"], ["menu-updates", "check-updates"],
  ["menu-new-window", "new-workspace-window"], ["menu-add-host", "add-server"], ["menu-import-ssh", "import-ssh-config"],
  ["menu-open-workspace", "workspace-library"], ["menu-save-workspace", "save-workspace-layout"],
  ["menu-hosts", "workspace-home"], ["menu-search", "command-search"],
]);

export async function runNativeMenu(id: string): Promise<void> {
  if (state.loading || shutdownFrozen()) return;
  const edit = editActions.find(action => id === `menu-${action}`);
  try {
    if (edit) { await editFocusedContent(edit); return; }
    if (quickMode || state.appDialogPrompt) return;
    if (id === "menu-about" && state.modal === "security") {
      const about = document.querySelector<HTMLElement>('[data-settings-page="about"]');
      if (about) await runAction("settings-page", about);
      return;
    }
    if (state.modal) return;
    if (id === "menu-new-terminal") {
      if (!runTerminalAction("new_tab")) await selectLocalWorkspace();
    } else if (id === "menu-help" || id === "menu-report") {
      const target = document.createElement("button");
      target.dataset.projectLink = id === "menu-help" ? "guide" : "issues";
      await runAction("open-project-link", target);
    } else {
      const action = workspaceActions.get(id);
      if (action) await runAction(action);
    }
  } catch (error) {
    setError(error);
  }
}

async function editFocusedContent(action: EditAction): Promise<void> {
  const target = document.activeElement;
  if (target?.closest(".terminal-host")) {
    if (action === "copy") runTerminalAction("copy_to_clipboard");
    if (action === "paste") runTerminalAction("paste_from_clipboard");
    if (action === "select-all") runTerminalAction("select_all");
    return;
  }
  if (target instanceof HTMLInputElement && target.type === "password" && (action === "copy" || action === "cut")) return;
  const input = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ? target : null;
  const editable = input ? !input.readOnly && !input.disabled : target instanceof HTMLElement && target.isContentEditable;
  if (action === "paste") {
    if (!editable) return;
    const text = await readText();
    if (text && document.activeElement === target && target?.isConnected) document.execCommand("insertText", false, text);
  } else if (action === "copy" || action === "cut") {
    if (action === "cut" && !editable) return;
    const start = input?.selectionStart;
    const end = input?.selectionEnd;
    const selection = document.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : undefined;
    const text = input && start != null && end != null ? input.value.slice(start, end) : selection?.toString();
    if (!text) return;
    await writeText(text);
    if (action !== "cut" || document.activeElement !== target || !target?.isConnected) return;
    if (input) {
      if (start !== input.selectionStart || end !== input.selectionEnd || input.value.slice(start ?? 0, end ?? 0) !== text) return;
    } else {
      const current = selection?.rangeCount ? selection.getRangeAt(0) : undefined;
      if (!range || !current || !(target instanceof HTMLElement) || !target.contains(range.commonAncestorContainer)
        || current.startContainer !== range.startContainer || current.startOffset !== range.startOffset
        || current.endContainer !== range.endContainer || current.endOffset !== range.endOffset
        || selection?.toString() !== text) return;
    }
    document.execCommand("delete");
  } else {
    document.execCommand(action === "select-all" ? "selectAll" : action);
  }
}

export function isSettingsShortcut(event: KeyboardEvent, mac: boolean): boolean {
  return !event.altKey && !event.shiftKey && event.metaKey === mac && event.ctrlKey === !mac
    && (event.code === "Comma" || event.key === ",");
}
