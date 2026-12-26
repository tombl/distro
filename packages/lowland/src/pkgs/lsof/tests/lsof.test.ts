// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, lib, lsof } from "../../index.ts";

test("lsof finds who has a file or a port open", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), lsof()), options);
  await guest.fs.mkdir("/etc", { recursive: true });
  await guest.fs.writeTextFile("/etc/passwd", "root:x:0:0:root:/root:/bin/sh\n");
  await guest.sh("ip link set lo up; echo data >file");
  const tail = await guest.spawn(["tail", "-f", "/tmp/file"]);
  const server = await guest.spawn(["nc", "-l", "-p", "8080", "-s", "127.0.0.1"]);
  await guest.listening(8080);

  // -F prints a field to a line: the process, its command, and each file.
  assert.equal(
    await guest.text(["lsof", "-F", "pcfn", "/tmp/file"]),
    `p${tail.pid}
ctail
f3
n/tmp/file
`,
  );
  assert.equal(await guest.text(["lsof", "-t", "/tmp/file"]), `${tail.pid}\n`);
  assert.match(
    await guest.text(["lsof", "-nP", "-iTCP:8080", "-sTCP:LISTEN"]),
    new RegExp(`^nc +${server.pid} .* TCP 127\\.0\\.0\\.1:8080 \\(LISTEN\\)$`, "m"),
  );

  await t.test("shows everything a process has open", async () => {
    const files = await guest.text(["lsof", "-p", `${tail.pid}`]);
    for (const kind of ["cwd +DIR .* /", "txt +REG .* /usr/bin/busybox", "0r? +FIFO .* pipe"])
      assert.match(files, new RegExp(`^tail .* ${kind}$`, "m"));
  });

  await t.test("ends its helper process", async () => {
    assert.doesNotMatch(await guest.sh("ps -o comm"), /lsof/);
  });

  await t.test("finds nothing when nothing has it open", async () => {
    await tail.close();
    const { status, stdout } = await guest.run(["lsof", "/tmp/file"]);
    assert.deepEqual([status.code, stdout.length], [1, 0]);
  });
});
