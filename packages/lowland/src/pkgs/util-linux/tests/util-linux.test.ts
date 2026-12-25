// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { host, merge, tree } from "../../../build/index.ts";
import { utilLinux } from "../../index.ts";

async function start(t: TestContext, name: string) {
  const { options } = await fixture(t);
  const script = host(new URL(`./${name}.sh`, import.meta.url));
  const root = merge(utilLinux(), utilLinux().tests, tree({ "/test.sh": script }));
  return boot(t, root, options);
}

async function run(t: TestContext, name: string) {
  const guest = await start(t, name);
  await guest.sh("sh /test.sh");
}

test("util-linux formats and searches text", (t) => run(t, "text"));
test("flock and setsid start commands", (t) => run(t, "spawn"));
test("script, more and irqtop work on terminals", (t) => run(t, "pty"));
test("util-linux mounts, checks and makes filesystems, and more", async (t) => {
  const guest = await start(t, "programs");
  // A pager only starts on a terminal.
  const child = await guest.spawn(["sh", "/test.sh"], {
    cwd: "/tmp",
    env: { TERM: "xterm" },
    terminal: true,
  });
  const output = await new Response(child.stdout).text();
  assert.equal((await child.status).code, 0, output);
});
