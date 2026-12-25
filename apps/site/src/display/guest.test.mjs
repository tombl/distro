// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { blockDevice } from "lowland/devices";
import { bootMachine } from "lowland/machine";
import { guestAgent, MountFlags } from "lowland/guest";
import { createNetwork, guestFetchHandler, hostFetchNetwork } from "lowland/network";
import { build } from "../../../../scripts/build.ts";
import { displayHost } from "./host.ts";
import * as images from "./images.ts";

// The first run may have to build Python.
const [bare, python] = await Promise.all([build(images.bare), build(images.python)]);

async function boot(t, system) {
  const network = createNetwork(hostFetchNetwork());
  t.after(() => network.close());
  const agent = guestAgent();
  const nic = network.attach(agent);
  const disk = blockDevice(await system.disk());
  const machine = await bootMachine({ cpus: 1, devices: [agent, disk, nic] });
  t.after(() => machine[Symbol.asyncDispose]());
  const guest = await agent.init(machine);
  await guest.fs.mkdir("/system");
  await guest.mount("/dev/vda", "/system", { type: "erofs", flags: MountFlags.RDONLY });
  await guest.enterRoot("/system");
  return { guest, nic, vsock: agent.vsock };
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
  const child = await guest.exec(argv, { env: { LOWLAND_DISPLAY: address } });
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
  const { guest, nic, vsock } = await boot(t, python);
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
  const fetch = guestFetchHandler(nic, { port });
  const response = await fetch(new Request(src));
  assert.equal(await response.text(), "Hello from Python");
  connection.postMessage(null);
  const result = await done;
  assert.equal(result.status.code, 0, new TextDecoder().decode(result.stderr));
});
