// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { blockDevice, networkDevice } from "lowland/devices";
import { bootMachine } from "lowland/machine";
import { guestAgent, MountFlags } from "lowland/guest";
import { dhcpServer, ethernetNetwork, fetchToHttp, ipv4Host } from "lowland/network";
import { build } from "../../../../scripts/build.ts";
import { displayHost } from "./host.ts";
import * as images from "./images.ts";

// The first run may have to build Python.
const [bare, python] = await Promise.all([build(images.bare), build(images.python)]);

async function boot(t, system, devices = []) {
  const agent = guestAgent();
  const disk = blockDevice(await system.disk(), { serial: "system" });
  const machine = await bootMachine({ cpus: 1, devices: [agent, disk, ...devices] });
  t.after(() => machine[Symbol.asyncDispose]());
  const guest = await agent.init(machine);
  await guest.fs.mkdir("/system");
  await guest.mount("/dev/disk/by-id/virtio-system", "/system", { type: "erofs", flags: MountFlags.RDONLY });
  await guest.enterRoot("/system");
  return { guest, vsock: agent.vsock };
}

test("the view APK uses the inherited display and waits for closure", { timeout: 30000 }, async t => {
  const { guest, vsock } = await boot(t, bare);
  assert.match(await guest.fs.readTextFile("/etc/apk/world"), /^view$/m);

  const argv = ["/usr/bin/view", "http://localhost:8765/hello?via=apk"];
  const missing = await guest.run(argv);
  assert.equal(missing.status.code, 1);
  assert.match(new TextDecoder().decode(missing.stderr), /no vsock display/);

  const host = displayHost(vsock, {
    acquire: port => ({ origin: `https://guest.test:${port}` }),
  });
  const { port1, port2 } = new MessageChannel();
  t.after(() => port1.close());
  host.listen(port2);
  const [{ address }] = await once(port1, "message");
  const offer = once(port1, "message");
  const child = await guest.spawn(argv, { env: { LOWLAND_DISPLAY: address } });
  const [{ src, connection }] = await offer;
  t.after(() => connection.close());
  assert.equal(src, "https://guest.test:8765/hello?via=apk");
  connection.postMessage(null);
  assert.equal((await child.status).code, 0);
  port1.postMessage(null);
  const [message] = await once(port1, "message");
  assert.equal(message.ended, true);
});

test("Python serves a document on port zero and owns its view", { timeout: 60000 }, async t => {
  const lan = ethernetNetwork();
  const router = ipv4Host(lan, "192.0.2.1/24");
  const dhcp = dhcpServer(router);
  t.after(() => { dhcp.close(); router.close(); lan.close(); });
  const nic = networkDevice(lan, { dhcp: true });
  const { guest, vsock } = await boot(t, python, [nic]);
  const ip = await dhcp.addressOf(nic);
  const host = displayHost(vsock, {
    acquire: port => ({ origin: `https://guest.test:${port}` }),
  });
  const { port1, port2 } = new MessageChannel();
  t.after(() => port1.close());
  host.listen(port2);
  const [{ address }] = await once(port1, "message");
  const offer = once(port1, "message");
  const program = `
from lowland_view import view_open
from socketserver import TCPServer
from http.server import BaseHTTPRequestHandler

class Page(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"Hello from Python")

with TCPServer(("", 0), Page) as server:
    port = server.server_address[1]
    with view_open(f"http://localhost:{port}/") as view:
        server.handle_request()
        assert view.recv(1) == b""
`;
  const done = guest.run(["/usr/bin/python3", "-c", program], { env: { LOWLAND_DISPLAY: address } });
  const [{ src, connection }] = await Promise.race([
    offer,
    done.then(result => assert.fail(new TextDecoder().decode(result.stderr) || "early exit")),
  ]);
  t.after(() => connection.close());
  const port = Number(new URL(src).port);
  const fetch = fetchToHttp(({ signal }) => router.connect(ip, { port, signal }));
  const response = await fetch(new Request(src));
  assert.equal(await response.text(), "Hello from Python");
  connection.postMessage(null);
  const result = await done;
  assert.equal(result.status.code, 0, new TextDecoder().decode(result.stderr));
});
