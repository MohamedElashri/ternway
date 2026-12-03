export type TabCloseScope = "one" | "others" | "left" | "right" | "all";

export function tabsToClose(order: readonly string[], target: string, scope: TabCloseScope): readonly string[] {
  const index = order.indexOf(target);
  if (index < 0) return [];
  switch (scope) {
    case "one": return [target];
    case "others": return order.filter(id => id !== target);
    case "left": return order.slice(0, index);
    case "right": return order.slice(index + 1);
    case "all": return order;
  }
}

/** Keep the selected tab when possible, then prefer its nearest surviving neighbor on the right. */
export function remainingTab(order: readonly string[], selected: string, remaining: ReadonlySet<string>): string | undefined {
  const index = order.indexOf(selected);
  return order.slice(Math.max(0, index)).find(id => remaining.has(id))
    ?? order.slice(0, Math.max(0, index)).reverse().find(id => remaining.has(id));
}
