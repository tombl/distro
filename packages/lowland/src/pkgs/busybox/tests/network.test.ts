// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox } from "../../index.ts";

test("network clients and servers talk over loopback", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, busybox(), options);
  await guest.sh("ip link set lo up; mkdir www ftp");
  await guest.fs.writeTextFile("/tmp/www/index.html", "network-content\n");
  await guest.fs.writeTextFile("/tmp/ftp/listing-file", "listing-content\n");

  /** Starts a server for one test, once the kernel lists its socket. */
  async function serve(argv: string[], port: number, table: "tcp" | "udp" = "tcp") {
    const server = await guest.spawn(argv, { stdio: ["null", "null", "null"] });
    // An unconnected UDP socket is in the closed state.
    const state = { tcp: "0A", udp: "07" }[table];
    const local = `:${port.toString(16).toUpperCase()}`;
    for (;;) {
      const sockets = (await guest.fs.readTextFile(`/proc/net/${table}`))
        .split("\n")
        .map((line) => line.trim().split(/\s+/));
      if (sockets.some((fields) => fields[1]?.endsWith(local) && fields[3] === state)) break;
    }
    return {
      status: server.status,
      async [Symbol.asyncDispose]() {
        server.kill();
        await server.status;
      },
    };
  }

  await t.test("wget and nc fetch from httpd", async () => {
    await using _ = await serve(["httpd", "-f", "-p", "127.0.0.1:18080", "-h", "/tmp/www"], 18080);
    assert.equal(
      await guest.sh("wget -q -O - http://127.0.0.1:18080/index.html"),
      "network-content\n",
    );
    assert.match(
      await guest.sh("printf 'GET /index.html HTTP/1.0\\r\\n\\r\\n' | nc -w 2 127.0.0.1 18080"),
      /^HTTP\/1\.\d 200 OK\r\n[^]*\r\n\r\nnetwork-content\n$/,
    );
  });

  /** Sends commands to an ftpd of its own, and returns its replies. */
  async function ftp(argv: string[], commands: string[]) {
    await using _ = await serve(["tcpsvd", "127.0.0.1", "18083", "ftpd", ...argv], 18083);
    const input = [...commands, "QUIT"].map((command) => `${command}\\r\\n`).join("");
    return await guest.sh(`printf '${input}' | nc -w 2 127.0.0.1 18083`);
  }

  async function check_listing(argv: string[], login: string[]) {
    const data = await serve(["sh", "-c", "nc -l -p 18084 > /tmp/listing"], 18084);
    // The data port, 18084, is 70 * 256 + 164.
    assert.match(await ftp(argv, [...login, "PORT 127,0,0,1,70,164", "LIST"]), /^226 /m);
    assert.equal((await data.status).code, 0);
    assert.match(await guest.fs.readTextFile("/tmp/listing"), /listing-file/);
  }

  await t.test("ftpd lists a directory over a data connection", () =>
    check_listing(["-A", "/tmp/ftp"], []),
  );

  await t.test("ftpd asks for a password", async () => {
    const hash = (await guest.sh("mkdir -p /etc; cryptpw -m sha256 secret")).trim();
    await guest.fs.writeTextFile("/etc/passwd", `user:${hash}:1000:1000::/:/bin/sh\n`);
    assert.match(
      await ftp(["/tmp/ftp"], ["USER user", "PASS wrong", "LIST"]),
      /^530 Login failed/m,
    );
    await check_listing(["/tmp/ftp"], ["USER user", "PASS secret"]);
  });

  await t.test("tcpsvd and udpsvd run a program for each client", async () => {
    await using _tcp = await serve(["tcpsvd", "127.0.0.1", "18081", "echo", "tcp-service"], 18081);
    assert.equal(await guest.sh("nc -w 2 127.0.0.1 18081 < /dev/null"), "tcp-service\n");
    await using _udp = await serve(
      ["udpsvd", "127.0.0.1", "18082", "echo", "udp-service"],
      18082,
      "udp",
    );
    assert.equal(await guest.sh("echo request | nc -u -w 1 127.0.0.1 18082"), "udp-service\n");
  });

  // Each starts a child that shares its memory and then cannot run a program:
  // wget looks for openssl before it falls back to its own TLS.
  await t.test("a child that fails to start leaves its parent running", async () => {
    const { status } = await guest.run([
      "wget",
      "-Y",
      "off",
      "-q",
      "-O",
      "/dev/null",
      "https://127.0.0.1:18085/",
    ]);
    assert.equal(status.code, 1);
    const timed = await guest.run(["busybox", "time", "/nonexistent"]);
    assert.equal(timed.status.code, 127);
  });
});
