import { Channel, invoke } from "@tauri-apps/api/core";
import { readText, writeText } from "./clipboard";
import { open } from "@tauri-apps/plugin-dialog";
import { errorText, OperationCancelledError } from "./command-client";
import { DesktopInputQueue, type DesktopInput } from "./desktop-input";
import { escapeHtml } from "./format";
import { render } from "./render";
import { syncCustomSelect } from "./select-controls";
import { cancelCurrentOperation, invokeCommand } from "./session";
import { root, state } from "./state";
import { showToast } from "./toasts";

type ScreenEvent =
  | { kind: "connected"; name: string }
  | { kind: "closed"; message: string }
  | { kind: "untrusted"; fingerprint: string; changed: boolean };
type DesktopProtocol = "vnc" | "rdp";
const defaultPort = { vnc: 5900, rdp: 3389 };
const emptyDraft = {
  protocol: "vnc" as DesktopProtocol, host: "", port: 5900, username: "", serverId: "", tlsPin: "",
  domain: "", monitors: 1, nla: true, sound: false, gatewayEndpoint: "", gatewayUsername: "",
};
let draft = { ...emptyDraft };
let status = "";
let certificate: Extract<ScreenEvent, { kind: "untrusted" }> | undefined;
let id: string | undefined;
let connected = false;
let canvas: HTMLCanvasElement | undefined;
const pending = new DesktopInputQueue();
let sending: string | undefined;
let audio: AudioContext | undefined;
let proxmox: { node: string; kind: "qemu" | "lxc"; vmid: number; caFile: string } | undefined;
let revision = 0;
const FRAME_INTERVAL = 55;
const MAX_CLIPBOARD_BYTES = 256 * 1024;

function renderScreen(): void {
  revision++;
  render();
}

export function openDesktopScreen(serverId = "", host = "", port?: number, protocol: DesktopProtocol = "vnc"): void {
  closeDesktopScreen();
  draft = { ...emptyDraft, protocol, host: host || (serverId ? "127.0.0.1" : ""), port: port ?? defaultPort[protocol], serverId };
  state.modal = "desktop-screen";
  renderScreen();
}

export function openProxmoxConsole(host = "", node = "", kind: "qemu" | "lxc" = "qemu", vmid = 0): void {
  closeDesktopScreen();
  proxmox = { node, kind, vmid, caFile: "" };
  draft = { ...emptyDraft, host, port: 8006 };
  state.modal = "desktop-screen";
  renderScreen();
}

export async function chooseProxmoxCa(): Promise<void> {
  if (!proxmox) return;
  const view = proxmox;
  try {
    const path = await open({ title: "Choose the Proxmox CA certificate", filters: [{ name: "PEM certificate", extensions: ["pem", "crt", "cer"] }] });
    if (typeof path === "string" && proxmox === view) {
      view.caFile = path;
      const field = root.querySelector<HTMLInputElement>('[data-form="desktop-screen"] [name="caFile"]');
      if (field) field.value = path;
    }
  } catch (error) { showToast(errorText(error), "info"); }
}

export function closeDesktopScreen(): void {
  if (state.activeOperation?.command === "desktop_screen_start") cancelCurrentOperation();
  const closingId = resetSession();
  status = "";
  certificate = undefined;
  proxmox = undefined;
  if (closingId) void invoke("desktop_screen_close", { id: closingId }).catch(() => undefined);
}

function resetSession(): string | undefined {
  const previous = id;
  id = undefined;
  connected = false;
  canvas = undefined;
  pending.clear();
  stopSound();
  return previous;
}

export async function connectDesktopScreen(form: HTMLFormElement): Promise<void> {
  if (id || state.modal !== "desktop-screen") return;
  const values = new FormData(form);
  if (proxmox) {
    const tokenField = form.elements.namedItem("token");
    const token = tokenField instanceof HTMLInputElement ? tokenField.value : "";
    if (tokenField instanceof HTMLInputElement) tokenField.value = "";
    draft.host = String(values.get("host") ?? "").trim();
    draft.port = Number(values.get("port"));
    proxmox.node = String(values.get("node") ?? "").trim();
    proxmox.kind = values.get("guestKind") === "lxc" ? "lxc" : "qemu";
    proxmox.vmid = Number(values.get("vmid"));
    proxmox.caFile = String(values.get("caFile") ?? "").trim();
    await connect("", null, { ...proxmox, token });
    return;
  }
  const fingerprint = String(values.get("tlsPin") ?? "").trim();
  const protocol = values.get("protocol") === "rdp" ? "rdp" : "vnc";
  const route = String(values.get("serverId") ?? "");
  const useGateway = protocol === "rdp" && route === "rd-gateway";
  draft = {
    protocol,
    host: String(values.get("host") ?? "").trim(),
    port: Number(values.get("port")),
    username: String(values.get("username") ?? "").trim(),
    serverId: route,
    tlsPin: fingerprint,
    domain: protocol === "rdp" ? String(values.get("domain") ?? "").trim() : "",
    monitors: protocol === "rdp" ? Number(values.get("monitors")) : 1,
    nla: values.get("nla") === "on",
    sound: protocol === "rdp" && values.get("sound") === "on",
    gatewayEndpoint: useGateway ? String(values.get("gatewayEndpoint") ?? "").trim() : "",
    gatewayUsername: useGateway ? String(values.get("gatewayUsername") ?? "").trim() : "",
  };
  const secret = form.elements.namedItem("password");
  const password = secret instanceof HTMLInputElement ? secret.value : "";
  if (secret instanceof HTMLInputElement) secret.value = "";
  const gatewayField = form.elements.namedItem("gatewayPassword");
  const gatewayPassword = useGateway && gatewayField instanceof HTMLInputElement ? gatewayField.value : "";
  if (gatewayField instanceof HTMLInputElement) gatewayField.value = "";
  if (draft.sound && typeof AudioContext === "function") {
    audio = new AudioContext();
    void audio.resume().catch(() => undefined);
  }
  await connect(password, useGateway ? { endpoint: draft.gatewayEndpoint, username: draft.gatewayUsername, password: gatewayPassword } : null);
}

export function stageDesktopCertificate(): void {
  if (!certificate) return;
  draft.tlsPin = certificate.fingerprint;
  certificate = undefined;
  status = "Fingerprint added. Enter the password if this desktop requires one.";
  renderScreen();
}

async function connect(password: string, gateway: { endpoint: string; username: string; password: string } | null, console?: NonNullable<typeof proxmox> & { token: string }): Promise<void> {
  if (id) return;
  const sessionId = crypto.randomUUID();
  id = sessionId;
  status = "Connecting…";
  certificate = undefined;
  const events = new Channel<ScreenEvent>(event => {
    if (id !== sessionId) return;
    if (event.kind === "connected") {
      status = event.name;
      connected = true;
      if (state.modal === "desktop-screen") renderScreen();
      void frames(sessionId);
      if (audio) void playDesktopAudio(sessionId, audio);
      return;
    }
    resetSession();
    if (event.kind === "untrusted") {
      certificate = event;
      status = event.changed ? "The desktop certificate differs from the entered fingerprint." : "Review the desktop certificate before connecting.";
    } else {
      status = event.message;
    }
    if (state.modal === "desktop-screen") renderScreen();
  });
  renderScreen();
  try {
    await invokeCommand("desktop_screen_start", { request: { ...draft, id: sessionId, serverId: gateway ? null : draft.serverId || null,
      username: draft.username || null, password: password || null, tlsPin: draft.tlsPin || null, domain: draft.domain || null, gateway, proxmox: console }, events });
    if (id !== sessionId) await invoke("desktop_screen_close", { id: sessionId }).catch(() => undefined);
  } catch (error) {
    if (id !== sessionId) return;
    resetSession();
    status = error instanceof OperationCancelledError ? "Connection cancelled." : errorText(error);
    if (state.modal === "desktop-screen") renderScreen();
  }
}

function stopSound(): void {
  if (audio) void audio.close().catch(() => undefined);
  audio = undefined;
}

async function playDesktopAudio(sessionId: string, context: AudioContext): Promise<void> {
  let next = 0;
  while (id === sessionId && audio === context) {
    try {
      const payload = new DataView(await invoke<ArrayBuffer>("desktop_screen_audio", { id: sessionId }));
      if (id !== sessionId || audio !== context) return;
      for (let offset = 0; offset + 10 <= payload.byteLength;) {
        const rate = payload.getUint32(offset, true), channels = payload.getUint16(offset + 4, true);
        const length = payload.getUint32(offset + 6, true);
        offset += 10;
        if (length === 0 || offset + length > payload.byteLength || ![1, 2].includes(channels) || length % (channels * 2)) break;
        const frames = length / (channels * 2);
        const buffer = context.createBuffer(channels, frames, rate);
        for (let channel = 0; channel < channels; channel++) {
          const output = buffer.getChannelData(channel);
          for (let index = 0; index < frames; index++) output[index] = payload.getInt16(offset + (index * channels + channel) * 2, true) / 32768;
        }
        offset += length;
        if (context.state !== "running" || next > context.currentTime + 0.45) continue;
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(context.destination);
        const start = Math.max(context.currentTime + 0.025, next);
        source.start(start);
        next = start + buffer.duration;
      }
    } catch { if (id !== sessionId) return; }
    await new Promise(resolve => setTimeout(resolve, 40));
  }
}

async function frames(sessionId: string): Promise<void> {
  let resync = true;
  let failures = 0;
  while (id === sessionId && connected) {
    const current = root.querySelector<HTMLCanvasElement>("[data-desktop-canvas]");
    if (current) {
      if (current !== canvas) {
        canvas = current;
        attachInput(current);
        resync = true;
      }
      try {
        const response = await invoke<ArrayBuffer>("desktop_screen_frame", { id: sessionId, full: resync });
        if (id !== sessionId) return;
        if (response.byteLength > 8) {
          const header = new DataView(response);
          const width = header.getUint16(0, true), height = header.getUint16(2, true);
          const image = await decodeFrame(new Blob([response.slice(8)], { type: "image/png" }));
          if (id !== sessionId) return;
          if (!current.isConnected || canvas !== current) continue;
          if (current.width !== width || current.height !== height) {
            current.width = width;
            current.height = height;
          }
          current.getContext("2d", { alpha: false })?.drawImage(image, header.getUint16(4, true), header.getUint16(6, true));
          resync = false;
          failures = 0;
          updateFrameLabel(width, height);
        }
      } catch {
        if (id !== sessionId) return;
        resync = true;
        if (++failures === 3) {
          const label = root.querySelector("[data-desktop-frame-status]");
          if (label) label.textContent = "Refreshing display…";
        }
      }
    }
    await new Promise(resolve => setTimeout(resolve, FRAME_INTERVAL));
  }
}

function updateFrameLabel(width: number, height: number): void {
  const label = root.querySelector("[data-desktop-frame-status]");
  const size = `${width} × ${height}`;
  if (label && label.textContent !== size) label.textContent = size;
}

export function toggleDesktopScale(button: HTMLElement): void {
  const viewport = root.querySelector("[data-desktop-viewport]");
  if (!viewport) return;
  const actual = viewport.classList.toggle("actual-size");
  button.textContent = actual ? "Fit desktop" : "Actual size";
}

function decodeFrame(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob);
  const image = new Image();
  image.src = url;
  return image.decode().then(() => image).finally(() => URL.revokeObjectURL(url));
}

function failInput(message: string): void {
  const sessionId = resetSession();
  status = message;
  if (state.modal === "desktop-screen") renderScreen();
  if (sessionId) void invoke("desktop_screen_close", { id: sessionId }).catch(() => undefined);
}

function send(input: DesktopInput): void {
  if (!id || !connected) return;
  if (!pending.push(input)) {
    failInput("The remote desktop stopped keeping up with input. Reconnect to continue.");
    return;
  }
  if (sending !== id) void flush(id);
}

async function flush(sessionId: string): Promise<void> {
  sending = sessionId;
  try {
    while (id === sessionId && pending.length) {
      await invoke("desktop_screen_input", { id: sessionId, input: pending.take(64) });
    }
  } catch (error) {
    if (id === sessionId) failInput(errorText(error));
  } finally {
    if (sending === sessionId) sending = undefined;
  }
}

const keys: Record<string, number> = {
  Backspace: 0xff08, Tab: 0xff09, Enter: 0xff0d, Pause: 0xff13, ScrollLock: 0xff14, Escape: 0xff1b,
  Home: 0xff50, ArrowLeft: 0xff51, ArrowUp: 0xff52, ArrowRight: 0xff53, ArrowDown: 0xff54,
  PageUp: 0xff55, PageDown: 0xff56, End: 0xff57, PrintScreen: 0xff61, Insert: 0xff63, ContextMenu: 0xff67,
  NumLock: 0xff7f, Delete: 0xffff, ShiftLeft: 0xffe1, ShiftRight: 0xffe2, ControlLeft: 0xffe3,
  ControlRight: 0xffe4, CapsLock: 0xffe5, MetaLeft: 0xffeb, MetaRight: 0xffec, AltLeft: 0xffe9, AltRight: 0xffea,
};

const scanCodes: Record<string, number> = {
  Escape: 0x01, Backspace: 0x0e, Tab: 0x0f, Enter: 0x1c, NumpadEnter: 0x9c, Space: 0x39,
  ControlLeft: 0x1d, ControlRight: 0x9d, ShiftLeft: 0x2a, ShiftRight: 0x36, AltLeft: 0x38, AltRight: 0xb8,
  CapsLock: 0x3a, NumLock: 0x45, ScrollLock: 0x46, MetaLeft: 0xdb, MetaRight: 0xdc, ContextMenu: 0xdd,
  Home: 0xc7, ArrowUp: 0xc8, PageUp: 0xc9, ArrowLeft: 0xcb, ArrowRight: 0xcd,
  End: 0xcf, ArrowDown: 0xd0, PageDown: 0xd1, Insert: 0xd2, Delete: 0xd3,
  F11: 0x57, F12: 0x58, PrintScreen: 0xb7,
};
for (const [codes, start] of [
  [["Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6", "Digit7", "Digit8", "Digit9", "Digit0", "Minus", "Equal"], 0x02],
  [["KeyQ", "KeyW", "KeyE", "KeyR", "KeyT", "KeyY", "KeyU", "KeyI", "KeyO", "KeyP", "BracketLeft", "BracketRight"], 0x10],
  [["KeyA", "KeyS", "KeyD", "KeyF", "KeyG", "KeyH", "KeyJ", "KeyK", "KeyL", "Semicolon", "Quote", "Backquote"], 0x1e],
  [["Backslash", "KeyZ", "KeyX", "KeyC", "KeyV", "KeyB", "KeyN", "KeyM", "Comma", "Period", "Slash"], 0x2b],
  [Array.from({ length: 10 }, (_, index) => `F${index + 1}`), 0x3b],
] as [string[], number][]) codes.forEach((code, index) => { scanCodes[code] = start + index; });

function keysym(event: KeyboardEvent): number | undefined {
  const fixed = keys[event.key] ?? keys[event.code];
  if (fixed) return fixed;
  if (/^F(?:[1-9]|1\d|2[0-4])$/.test(event.key)) return 0xffbd + Number(event.key.slice(1));
  if (event.ctrlKey && /^[A-Z]$/.test(event.code.slice(3)) && event.code.startsWith("Key")) {
    return event.code.toLowerCase().charCodeAt(3);
  }
  if ([...event.key].length !== 1) return;
  const scalar = event.key.codePointAt(0)!;
  return scalar <= 0xff ? scalar : 0x01000000 | scalar;
}

function attachInput(element: HTMLCanvasElement): void {
  const down = new Map<string, { keysym: number; scancode: number }>();
  const pointer = (event: MouseEvent, buttons: number): void => {
    if (!element.width || !element.height) return;
    const rect = element.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = Math.min(element.width - 1, Math.max(0, Math.floor((event.clientX - rect.x) * element.width / rect.width)));
    const y = Math.min(element.height - 1, Math.max(0, Math.floor((event.clientY - rect.y) * element.height / rect.height)));
    send({ kind: "pointer", x, y, buttons });
  };
  const buttons = (mask: number): number => (mask & 1) | ((mask & 2) << 1) | ((mask & 4) >> 1);
  element.addEventListener("pointerdown", event => {
    element.focus();
    element.setPointerCapture(event.pointerId);
    pointer(event, buttons(event.buttons));
  });
  element.addEventListener("pointermove", event => pointer(event, buttons(event.buttons)));
  element.addEventListener("pointerup", event => pointer(event, buttons(event.buttons)));
  element.addEventListener("pointercancel", event => pointer(event, 0));
  element.addEventListener("lostpointercapture", () => {
    const last = pending.lastPointer;
    if (last?.buttons) send({ ...last, buttons: 0 });
  });
  element.addEventListener("contextmenu", event => event.preventDefault());
  element.addEventListener("wheel", event => {
    event.preventDefault();
    const held = buttons(event.buttons);
    const scroll = Math.abs(event.deltaX) > Math.abs(event.deltaY)
      ? event.deltaX < 0 ? 32 : 64 : event.deltaY < 0 ? 8 : 16;
    pointer(event, held | scroll);
    pointer(event, held);
  }, { passive: false });
  element.addEventListener("keydown", event => {
    if (event.key === "Escape" && event.ctrlKey && event.altKey && event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      root.querySelector<HTMLElement>("[data-action=desktop-scale]")?.focus();
      return;
    }
    const key = keysym(event) ?? 0;
    const scan = event.ctrlKey || event.metaKey || event.altKey || [...event.key].length !== 1 ? scanCodes[event.code] ?? 0 : 0;
    const code = down.get(event.code) ?? { keysym: key, scancode: scan };
    if (!code.keysym && !code.scancode) return;
    event.preventDefault();
    event.stopPropagation();
    down.set(event.code, code);
    send({ kind: "key", ...code, down: true });
  });
  element.addEventListener("keyup", event => {
    const code = down.get(event.code);
    if (!code) return;
    event.preventDefault();
    event.stopPropagation();
    down.delete(event.code);
    send({ kind: "key", ...code, down: false });
  });
  element.addEventListener("blur", () => {
    for (const code of down.values()) send({ kind: "key", ...code, down: false });
    down.clear();
    const pointer = pending.lastPointer;
    if (pointer?.buttons) send({ ...pointer, buttons: 0 });
  });
}

export async function copyDesktopClipboard(toServer: boolean): Promise<void> {
  if (!id || !connected) return;
  const sessionId = id;
  try {
    if (toServer) {
      const text = await readText();
      if (id === sessionId) {
        if (new TextEncoder().encode(text).byteLength > MAX_CLIPBOARD_BYTES) {
          showToast("Choose up to 256 KB of clipboard text to send.", "info");
        } else send({ kind: "clipboard", text });
      }
    } else {
      const text = await invoke<string | null>("desktop_screen_clipboard", { id: sessionId });
      if (id === sessionId) {
        if (text === null) showToast("There is no remote clipboard text yet.", "info");
        else await writeText(text);
      }
    }
  } catch (error) { showToast(errorText(error), "info"); }
}

export function renderDesktopScreen(): string {
  if (connected) return `<div class="desktop-screen-body" data-retain-modal="desktop-${revision}">
    <div class="desktop-screen-tools"><div class="desktop-screen-label"><strong>${escapeHtml(status || draft.host)}</strong>
        <small data-desktop-frame-status>Waiting for display…</small></div>
      <button type="button" class="button button-quiet" data-action="desktop-scale">Actual size</button>
      <button type="button" class="button button-quiet" data-action="desktop-paste">Send clipboard text</button>
      <button type="button" class="button button-quiet" data-action="desktop-copy">Copy remote text</button>
    </div>
    <div class="desktop-screen-canvas" data-desktop-viewport><canvas width="0" height="0" data-desktop-canvas tabindex="0" aria-label="Remote desktop. Press Control, Alt, Shift and Escape to return to the viewer controls." aria-keyshortcuts="Control+Alt+Shift+Escape"></canvas></div>
  </div>`;
  if (proxmox) return `<form class="modal-body form-stack" data-form="desktop-screen" data-retain-modal="desktop-${revision}">
    ${status ? `<p role="status">${escapeHtml(status)}</p>` : ""}
    <div class="form-grid"><label class="field"><span>Proxmox HTTPS hostname</span><input name="host" required value="${escapeHtml(draft.host)}" autofocus/></label>
      <label class="field"><span>HTTPS port</span><input name="port" type="number" min="1" max="65535" required value="${draft.port}"/></label></div>
    <div class="form-grid"><label class="field"><span>Node</span><input name="node" value="${escapeHtml(proxmox.node)}" required maxlength="63"/></label>
      <label class="field"><span>Guest ID</span><input name="vmid" type="number" min="100" max="999999999" required value="${proxmox.vmid || ""}"/></label></div>
    <label class="field"><span>Guest type</span><select name="guestKind"><option value="qemu">Virtual machine</option><option value="lxc"${proxmox.kind === "lxc" ? " selected" : ""}>LXC container</option></select></label>
    <label class="field"><span>API token</span><input type="password" name="token" autocomplete="off" placeholder="user@realm!name=secret" required/></label>
    <label class="field"><span>CA certificate <small>optional</small></span><input name="caFile" value="${escapeHtml(proxmox.caFile)}" placeholder="Use system certificate authorities"/></label>
    <div class="modal-actions"><button type="button" class="button button-quiet" data-action="desktop-proxmox-ca">Choose CA certificate</button>
      <button type="submit" class="button button-primary"${id ? " disabled" : ""}>Open console</button></div>
  </form>`;
  const hosts = state.snapshot.servers.map(server => `<option value="${escapeHtml(server.id)}"${server.id === draft.serverId ? " selected" : ""}>${escapeHtml(server.name)}</option>`).join("");
  const focus = certificate ? "" : " autofocus";
  return `<form class="modal-body form-stack" data-form="desktop-screen" data-retain-modal="desktop-${revision}" data-desktop-protocol="${draft.protocol}" data-desktop-route="${draft.serverId === "rd-gateway" ? "gateway" : "standard"}">
    ${status ? `<p role="status">${escapeHtml(status)}</p>` : ""}
    ${certificate ? `<div class="credential-warning"><div><strong>Server SHA-256 fingerprint</strong><p><code>${escapeHtml(certificate.fingerprint)}</code></p><button type="button" class="button button-quiet" data-action="desktop-stage-certificate">Use verified fingerprint</button></div></div>` : ""}
    <label class="field"><span>Protocol</span><select name="protocol"><option value="vnc">VNC</option><option value="rdp"${draft.protocol === "rdp" ? " selected" : ""}>RDP</option></select></label>
    <div class="form-grid"><label class="field"><span>Desktop hostname</span><input name="host" required value="${escapeHtml(draft.host)}"${focus}/></label>
      <label class="field"><span>Port</span><input name="port" type="number" min="1" max="65535" required value="${draft.port}"/></label></div>
    <label class="field"><span>Connect through</span><select name="serverId"><option value="">Direct TLS</option><option value="rd-gateway"${draft.serverId === "rd-gateway" ? " selected" : ""}${draft.protocol === "vnc" ? " disabled" : ""}>RD Gateway</option>${hosts}</select></label>
    <div class="form-grid"><label class="field"><span>Username</span><input name="username" value="${escapeHtml(draft.username)}" autocomplete="off"/></label>
      <label class="field"><span>Password</span><input name="password" type="password" autocomplete="off"/></label></div>
    <div class="desktop-rdp-options form-stack"><div class="form-grid"><label class="field"><span>Domain <small>optional</small></span><input name="domain" value="${escapeHtml(draft.domain)}"/></label>
      <label class="field"><span>Displays</span><select name="monitors">${[1, 2, 3, 4].map(count => `<option value="${count}"${draft.monitors === count ? " selected" : ""}>${count}</option>`).join("")}</select></label></div>
      <div class="row-actions"><label class="favorite-check"><input type="checkbox" name="nla"${draft.nla ? " checked" : ""}/><span></span>Network Level Authentication</label>
      <label class="favorite-check"><input type="checkbox" name="sound"${draft.sound ? " checked" : ""}/><span></span>Play remote audio</label></div>
    </div>
    <div class="desktop-gateway-options form-stack">
      <label class="field"><span>Gateway hostname and optional port</span><input name="gatewayEndpoint" value="${escapeHtml(draft.gatewayEndpoint)}" placeholder="gateway.example.com:443"/></label>
      <div class="form-grid"><label class="field"><span>Gateway username</span><input name="gatewayUsername" value="${escapeHtml(draft.gatewayUsername)}" autocomplete="off"/></label>
        <label class="field"><span>Gateway password</span><input name="gatewayPassword" type="password" autocomplete="off"/></label></div>
    </div>
    <label class="field"><span>TLS fingerprint <small>SHA-256</small></span><input name="tlsPin" value="${escapeHtml(draft.tlsPin)}" spellcheck="false" autocomplete="off"/></label>
    <div class="modal-actions"><button type="button" class="button button-quiet" data-action="open-proxmox-console">Proxmox console</button>
      <button type="submit" class="button button-primary"${id ? " disabled" : ""}>Connect</button></div>
  </form>`;
}

export function updateDesktopScreenForm(select: HTMLSelectElement): void {
  const form = select.form;
  if (form?.dataset.form !== "desktop-screen") return;
  const route = form.elements.namedItem("serverId");
  if (!(route instanceof HTMLSelectElement)) return;
  if (select.name === "protocol") {
    const protocol = select.value === "rdp" ? "rdp" : "vnc";
    const previous = protocol === "rdp" ? "vnc" : "rdp";
    form.dataset.desktopProtocol = protocol;
    const port = form.elements.namedItem("port") as HTMLInputElement;
    if (!port.value || Number(port.value) === defaultPort[previous]) port.value = String(defaultPort[protocol]);
    route.querySelector<HTMLOptionElement>('option[value="rd-gateway"]')!.disabled = protocol !== "rdp";
    if (protocol !== "rdp" && route.value === "rd-gateway") route.value = "";
    const picker = route.closest<HTMLElement>(".custom-select");
    if (picker) syncCustomSelect(picker);
  }
  form.dataset.desktopRoute = route.value === "rd-gateway" ? "gateway" : "standard";
}
