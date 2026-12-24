// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { lib, openssl, socat } from "../../index.ts";

// Several of socat's transfer buffers.
const DATA = Array.from({ length: 400 }, (_, i) => `line ${i} the quick brown fox\n`).join("");

async function start(t: TestContext) {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(socat(), openssl()), options);
  await guest.text(["ip", "link", "set", "lo", "up"]);
  await guest.fs.writeTextFile("/tmp/data", DATA);
  return guest;
}

test("socat relays files and sockets", async (t) => {
  const guest = await start(t);
  const version = await guest.text(["socat", "-V"]);
  assert.match(version, /socat version 1\.8\.1\.3 /);
  for (const feature of ["OPENSSL", "EXEC", "SYSTEM", "SHELL", "PTY", "UNIX", "VSOCK"])
    assert.match(version, new RegExp(`#define WITH_${feature} 1`));
  assert.match(version, /#undef WITH_READLINE/);

  await guest.text(["socat", "-u", "FILE:data", "CREATE:copy"]);
  assert.equal(await guest.fs.readTextFile("/tmp/copy"), DATA);

  const relay = async (server: string, client: string, ready: () => Promise<unknown>) => {
    const listener = await guest.spawn(["socat", "-u", server, "-"]);
    await ready();
    // -d0 leaves out its warning that it doesn't check CRLs.
    await guest.text(["socat", "-d0", "-u", "FILE:data", client]);
    assert.equal(await new Response(listener.stdout).text(), DATA, server);
    assert.ok((await listener.status).success, server);
  };
  await relay("TCP4-LISTEN:9000", "TCP4:127.0.0.1:9000", () => guest.listening(9000));
  const exists = (path: string) => () => guest.sh(`until test -S ${path}; do sleep 0.05; done`);
  await relay("UNIX-LISTEN:/tmp/relay", "UNIX-CONNECT:/tmp/relay", exists("/tmp/relay"));

  // Connects to itself over vsock's loopback address. Nothing lists the
  // listener, so retry.
  await relay("VSOCK-LISTEN:4322", "VSOCK-CONNECT:1:4322,retry=100,interval=0.05", async () => {});

  // And to the host, which echoes until socat closes its side.
  guest.vsock.listen(7, async (connection) => {
    for (;;) {
      const chunk = await connection.read();
      if (chunk.byteLength === 0) return;
      await connection.write(chunk);
    }
  });
  assert.equal(await guest.sh("socat - VSOCK-CONNECT:2:7 < data"), DATA);

  await guest.sh(
    `openssl req -new -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
      -keyout key.pem -out cert.pem -days 1 -subj /CN=localhost 2>/dev/null`,
  );
  await relay(
    "OPENSSL-LISTEN:9003,cert=/tmp/cert.pem,key=/tmp/key.pem,verify=0",
    "OPENSSL:127.0.0.1:9003,cafile=cert.pem,commonname=localhost",
    () => guest.listening(9003),
  );
  // Without cafile, it trusts what the system does.
  const server = "OPENSSL-LISTEN:9004,cert=/tmp/cert.pem,key=/tmp/key.pem,verify=0";
  const client = "OPENSSL:127.0.0.1:9004,commonname=localhost";
  const untrusted = await guest.spawn(["socat", "-u", server, "-"], {
    stdio: ["null", "null", "null"],
  });
  await guest.listening(9004);
  const refused = await guest.run(["socat", "-u", "FILE:data", client], { cwd: "/tmp" });
  assert.match(new TextDecoder().decode(refused.stderr), /certificate verify failed/);
  await untrusted.status;
  await guest.sh("cat cert.pem >> /etc/ssl/cert.pem");
  await relay(server, client, () => guest.listening(9004));
});

test("socat runs programs", async (t) => {
  const guest = await start(t);
  const output = (address: string) => guest.text(["socat", "-u", address, "-"]);
  assert.equal(await output("EXEC:/bin/echo hello"), "hello\n");
  assert.equal(await output("EXEC:/bin/echo hello,pipes"), "hello\n");
  assert.equal(await output("SYSTEM:echo $((6 * 7))"), "42\n");
  assert.equal(await guest.sh("SHELL=/bin/sh socat -u 'SHELL:echo hello' -"), "hello\n");
  assert.equal(await guest.text(["socat", "-u", "FILE:data", "EXEC:/bin/cat,nofork"]), DATA);

  // A program on a terminal of its own.
  await guest.fs.writeTextFile("/tmp/tty.sh", "#!/bin/sh\ntty\ntest -t 1 && stty size\n", {
    mode: 0o755,
  });
  const terminal = "EXEC:/tmp/tty.sh,pty,setsid,ctty,winsz=90:30";
  assert.match(
    await guest.text(["socat", "STDIO,ignoreeof", terminal]),
    /^\/dev\/pts\/\d+\r\n30 90\r\n$/,
  );

  const service = await guest.spawn(["socat", "TCP4-LISTEN:9001", "EXEC:/bin/cat"]);
  await guest.listening(9001);
  assert.equal(await guest.sh("socat - TCP4:127.0.0.1:9001 < data"), DATA);
  assert.ok((await service.status).success);

  // This would have to return twice from a function, as fork() does.
  const forking = await guest.spawn(["socat", "TCP4-LISTEN:9002,fork", "EXEC:/bin/cat"]);
  await guest.listening(9002);
  await guest.run(["socat", "-u", "FILE:data", "TCP4:127.0.0.1:9002"], { cwd: "/tmp" });
  assert.match(
    await new Response(forking.stderr).text(),
    /address option "fork" is not supported on this platform/,
  );
  assert.equal((await forking.status).success, false);
});
