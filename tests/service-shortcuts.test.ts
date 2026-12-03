import assert from "node:assert/strict";
import { test } from "node:test";
import { endpointForService, publishedTcpPorts, renderShortcutDialogBody } from "../src/app/service-shortcuts-view.ts";

test("service shortcuts preserve the address family of listening sockets", () => {
  assert.deepEqual(endpointForService("0.0.0.0:3000"), { host: "127.0.0.1", port: 3000 });
  assert.deepEqual(endpointForService("[::]:3000"), { host: "::1", port: 3000 });
  assert.deepEqual(endpointForService(":::3000"), { host: "::1", port: 3000 });
  assert.deepEqual(endpointForService("10.0.0.2:3000"), { host: "10.0.0.2", port: 3000 });
  assert.equal(endpointForService("0.0.0.0:0"), null);
});

test("only published TCP ports become container service shortcuts", () => {
  const ports = "[::]:8080->80/tcp, 0.0.0.0:8080->80/tcp, 10.0.0.2:8080->80/tcp, [::]:8443->443/tcp, 0.0.0.0:5353->53/udp, 5432/tcp";
  assert.deepEqual(publishedTcpPorts(ports), [
    { address: "0.0.0.0:8080", port: 8080 },
    { address: "10.0.0.2:8080", port: 8080 },
    { address: "[::]:8443", port: 8443 },
  ]);
});

test("service details are escaped and running shortcuts can stop their tunnel", () => {
  const body = renderShortcutDialogBody({
    serverId: "host",
    items: [{
      id: "fixture", serverId: "host", name: 'Grafana "<admin>"', targetHost: "::1",
      targetPort: 443, scheme: "https", path: '/dashboard?text="<test>"', running: true,
    }],
  });
  assert.match(body, /https:\/\/\[::1\]:443\/dashboard\?text=&quot;&lt;test&gt;&quot;/);
  assert.match(body, /aria-label="Open Grafana &quot;&lt;admin&gt;&quot; in browser"/);
  assert.match(body, /data-action="stop-service-shortcut"/);
  assert.doesNotMatch(body, /<admin>|<test>/);
});

test("desktop shortcuts offer RDP and VNC and disable the browser path", () => {
  const panel = renderShortcutDialogBody({
    serverId: "host", items: [], draft: {
      name: "Desktop", targetHost: "127.0.0.1", targetPort: "5900", scheme: "vnc", path: "/",
    },
  });
  assert.match(panel, /<option value="rdp"[^>]*>RDP<\/option>/);
  assert.match(panel, /<option value="vnc" selected>VNC<\/option>/);
  assert.match(panel, /data-browser-path hidden><span>Browser path<\/span><input name="path" disabled/);
});
