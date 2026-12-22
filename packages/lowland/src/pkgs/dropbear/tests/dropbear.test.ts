// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { dropbear } from "../../index.ts";

test("a client logs in with its key and runs commands", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, dropbear(), options);
  await guest.sh(`
    ip link set lo up
    mkdir -p /etc /root/.ssh
    chmod 700 /root /root/.ssh
    echo root:x:0:0:root:/root:/bin/sh > /etc/passwd
    echo root:x:0: > /etc/group
    for key in host client stranger; do
      dropbearkey -t ed25519 -f $key > $key.pub 2>&1
      grep -q ^Fingerprint: $key.pub
    done
    grep ^ssh-ed25519 client.pub > /root/.ssh/authorized_keys
  `);
  // dropbear handles one connection, on its standard input and output.
  const server = "tcpsvd -E 127.0.0.1 2222 dropbear -i -E -s -r /tmp/host";
  await guest.spawn(server.split(" "), { stdio: ["null", "null", "null"] });
  await guest.listening(2222);
  // -y -y: accept any host key.
  const ssh = (key: string, ...args: string[]) =>
    `dbclient -y -y -i /tmp/${key} -p 2222 ${args.join(" ")}`.split(" ");
  const run = async (argv: string[], env: Record<string, string> = {}) => {
    const { status, stdout, stderr } = await guest.run(argv, { env });
    const text = new TextDecoder();
    return { code: status.code, output: text.decode(stdout), errors: text.decode(stderr) };
  };

  const plain = await run([...ssh("client", "-T root@127.0.0.1"), "echo $((6 * 7)); exit 3"]);
  assert.deepEqual([plain.code, plain.output], [3, "42\n"], plain.errors);

  const child = await guest.spawn(
    [...ssh("client", "-t root@127.0.0.1"), "tty && test -t 0 && test -t 2 && stty size"],
    { terminal: { rows: 30, columns: 90 } },
  );
  const screen = await new Response(child.stdout).text();
  assert.equal((await child.status).code, 0, screen);
  assert.match(screen, /\/dev\/pts\/\d+\r\n30 90\r\n/);

  // The agent isn't there, but the server makes its end of the connection.
  const forwarded = await run(
    [...ssh("client", "-A -T root@127.0.0.1"), 'test -S "$SSH_AUTH_SOCK" && echo socket'],
    { SSH_AUTH_SOCK: "/tmp/no-agent" },
  );
  assert.equal(forwarded.output, "socket\n", forwarded.errors);

  const refused = await run([...ssh("stranger", "-T root@127.0.0.1"), "echo no"]);
  assert.deepEqual([refused.code, refused.output], [1, ""], refused.errors);
});
