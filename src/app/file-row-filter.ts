import { reconcileChildren } from "./connection-list.ts";

type SearchableRow = { node: HTMLTableRowElement; name: string };
const tables = new WeakMap<HTMLTableSectionElement, { rows: SearchableRow[]; mounted: HTMLElement[] }>();

/** Unmatched rows keep their controls and selection while out of the table layout. */
export function filterFileTable(empty: HTMLTableRowElement, searchAttribute: string, query: string): number {
  const body = empty.parentElement as HTMLTableSectionElement;
  let table = tables.get(body);
  if (!table) {
    const mounted = Array.from(body.rows);
    const rows = mounted.flatMap(node => {
      const name = node.getAttribute(searchAttribute);
      return name === null ? [] : [{ node, name }];
    });
    table = { rows, mounted };
    tables.set(body, table);
  }
  const matching: HTMLElement[] = [];
  for (const { node, name } of table.rows) {
    if (!name.includes(query)) continue;
    if (node.hidden) node.hidden = false;
    matching.push(node);
  }
  const count = matching.length;
  if (empty.hidden !== Boolean(count)) empty.hidden = Boolean(count);
  matching.push(empty);

  const { mounted } = table;
  if (matching.length === mounted.length && matching.every((row, i) => row === mounted[i])) return count;
  // Bulk removal avoids processing hundreds of individual row removals.
  if (matching.length * 4 < mounted.length && !body.contains(body.ownerDocument.activeElement)) {
    const remaining = body.ownerDocument.createDocumentFragment();
    for (const row of matching) remaining.append(row);
    body.replaceChildren(remaining);
  } else {
    reconcileChildren(body, matching);
  }
  table.mounted = matching;
  return count;
}
