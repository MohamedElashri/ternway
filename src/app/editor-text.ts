function originalOffset(text: string, offset: number): number {
  for (let pair = text.indexOf("\r\n"); pair >= 0 && pair < offset; pair = text.indexOf("\r\n", pair + 2)) offset++;
  return offset;
}

/** Apply a textarea edit while keeping the original line endings outside the edit. */
export function applyEditorText(previous: string, next: string): string {
  const displayed = previous.replace(/\r\n?/g, "\n");
  if (displayed === next) return previous;
  let start = 0;
  while (start < displayed.length && start < next.length && displayed[start] === next[start]) start++;
  let oldEnd = displayed.length;
  let newEnd = next.length;
  while (oldEnd > start && newEnd > start && displayed[oldEnd - 1] === next[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }

  const from = originalOffset(previous, start);
  const to = originalOffset(previous, oldEnd);
  const prefix = previous.slice(0, from);
  const removed = previous.slice(from, to).match(/\r\n|\r|\n/g) ?? [];
  const nearest = Math.max(prefix.lastIndexOf("\n"), prefix.lastIndexOf("\r"));
  const ending = nearest < 0 ? previous.match(/\r\n|\r|\n/)?.[0] ?? "\n"
    : prefix[nearest] === "\n" && prefix[nearest - 1] === "\r" ? "\r\n" : prefix[nearest];
  let index = 0;
  const replacement = next.slice(start, newEnd).replaceAll("\n", () => removed[index++] ?? ending);
  return prefix + replacement + previous.slice(to);
}
