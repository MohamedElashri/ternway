const HISTORY_LIMIT = 100;

/** One back/forward history for each open workspace. Only successful visits are recorded. */
export class DirectoryHistory {
  private entries: string[];
  private index = 0;

  constructor(initialPath: string) {
    this.entries = [initialPath];
  }

  target(step: -1 | 1): string | undefined {
    return this.entries[this.index + step];
  }

  record(path: string): void {
    if (path === this.entries[this.index]) return;
    this.entries = [...this.entries.slice(0, this.index + 1), path].slice(-HISTORY_LIMIT);
    this.index = this.entries.length - 1;
  }

  step(direction: -1 | 1): void {
    if (this.target(direction) !== undefined) this.index += direction;
  }
}
