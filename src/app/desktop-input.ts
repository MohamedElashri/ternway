export type DesktopPointer = { kind: "pointer"; x: number; y: number; buttons: number };

export type DesktopInput =
  | DesktopPointer
  | { kind: "key"; keysym: number; scancode: number; down: boolean }
  | { kind: "clipboard"; text: string };

type Entry = { input: DesktopInput; movement: boolean };

export class DesktopInputQueue {
  private entries: Entry[] = [];
  private pointer: DesktopPointer | undefined;
  private readonly capacity: number;

  constructor(capacity = 512) { this.capacity = capacity; }

  get length(): number { return this.entries.length; }
  get lastPointer(): DesktopPointer | undefined { return this.pointer; }

  push(input: DesktopInput): boolean {
    const movement = input.kind === "pointer" && (this.pointer?.buttons ?? 0) === input.buttons;
    if (input.kind === "pointer") this.pointer = input;
    const tail = this.entries.at(-1);
    // Keep button-down and button-up at their original coordinates, including wheel pulses.
    if (movement && tail?.movement) {
      tail.input = input;
      return true;
    }
    if (this.entries.length >= this.capacity) {
      if (movement) return true;
      const disposable = this.entries.findIndex(entry => entry.movement);
      if (disposable < 0) return false;
      this.entries.splice(disposable, 1);
    }
    this.entries.push({ input, movement });
    return true;
  }

  take(count: number): DesktopInput[] {
    const clipboard = this.entries.slice(0, count).findIndex(entry => entry.input.kind === "clipboard");
    const size = clipboard < 0 ? count : Math.max(1, clipboard);
    return this.entries.splice(0, size).map(entry => entry.input);
  }

  clear(): void {
    this.entries = [];
    this.pointer = undefined;
  }
}
