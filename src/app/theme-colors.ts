export type ColorMode = "light" | "dark";

export const ANSI_NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite"] as const;

export const HEX_COLOR = /^#[0-9a-f]{6}$/i;

function channels(hex: string): number[] {
  return [1, 3, 5].map(start => parseInt(hex.slice(start, start + 2), 16));
}

function mix(from: string, to: string, amount: number): string {
  const target = channels(to);
  return "#" + channels(from).map((value, i) => Math.round(value + (target[i] - value) * amount).toString(16).padStart(2, "0")).join("");
}

function luminance(hex: string): number {
  const [red, green, blue] = channels(hex).map(channel => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

export function contrast(a: string, b: string): number {
  const first = luminance(a) + 0.05;
  const second = luminance(b) + 0.05;
  return Math.max(first, second) / Math.min(first, second);
}

function contrastingText(background: string): string {
  return contrast("#ffffff", background) >= contrast("#000000", background) ? "#ffffff" : "#000000";
}

export function readableColor(color: string, backgrounds: string[], minimum = 4.5): string {
  const readable = (candidate: string) => backgrounds.every(background => contrast(candidate, background) >= minimum);
  if (readable(color)) return color;
  const target = contrastingText(backgrounds[0]);
  for (let step = 1; step < 20; step++) {
    const candidate = mix(color, target, step / 20);
    if (readable(candidate)) return candidate;
  }
  return target;
}

export function workspaceAccent(color: string, canvas: string, paper: string, deep: string): Record<string, string> {
  const accent = readableColor(color, [canvas, paper, deep]);
  const onAccent = contrastingText(accent);
  return {
    accent,
    "accent-strong": mix(accent, onAccent === "#ffffff" ? "#000000" : "#ffffff", 0.14),
    "accent-soft": mix(canvas, accent, 0.13),
    "on-accent": onAccent,
  };
}

export function workspaceColors(mode: ColorMode, canvas: string, text: string, accentColor: string, ansi: readonly string[]): Record<string, string> {
  const dark = mode === "dark";
  const paper = mix(canvas, "#ffffff", dark ? 0.045 : 0.58);
  const deep = mix(canvas, "#000000", dark ? 0.16 : 0.045);
  const tone = (color: string) => readableColor(color, [canvas, paper, deep]);
  const ink = tone(text);
  const green = tone(ansi[2]);
  const orange = tone(ansi[3]);
  const cyan = tone(ansi[6]);
  const red = tone(ansi[1]);
  return {
    ink,
    muted: tone(mix(ink, canvas, 0.22)),
    faint: tone(mix(ink, canvas, 0.34)),
    paper,
    canvas,
    "canvas-deep": deep,
    line: mix(canvas, ink, 0.15),
    "line-strong": mix(canvas, ink, 0.28),
    ...workspaceAccent(accentColor, canvas, paper, deep),
    green,
    "green-strong": green,
    "green-soft": mix(canvas, green, 0.14),
    orange,
    "orange-soft": mix(canvas, orange, 0.14),
    cyan,
    "cyan-soft": mix(canvas, cyan, 0.14),
    red,
    "red-soft": mix(canvas, red, 0.14),
    pink: tone(ansi[5]),
    shadow: dark ? "0 18px 55px rgba(0, 0, 0, .35)" : "0 18px 55px rgba(0, 0, 0, .12)",
    "shadow-color": dark ? "rgba(0, 0, 0, .40)" : "rgba(0, 0, 0, .12)",
  };
}

export function terminalColors(chrome: Record<string, string>, background: string, foreground: string): Record<string, string> {
  return {
    "term-bg": background,
    "term-chrome": chrome.paper,
    "term-line": chrome.line,
    "term-line-strong": chrome["line-strong"],
    "term-fg": foreground,
    "term-muted": readableColor(chrome.muted, [background]),
    "term-faint": readableColor(chrome.faint, [background]),
  };
}
