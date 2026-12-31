// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, htop, lib } from "../../index.ts";

test("htop shows processes, and quits", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, htop(), options);
  assert.match(await guest.text(["htop", "--version"]), /^htop 3\.5\.3/);

  const child = await guest.spawn(["htop", "--delay=5"], {
    env: { TERM: "xterm-256color", LANG: "C.UTF-8", HOME: "/tmp" },
    terminal: { rows: 30, columns: 120 },
  });
  const screen = new Screen(child);
  await screen.expect(/Tasks:/);
  await screen.expect(/Load average:/);
  // A filter that only its own command line matches leaves it selected.
  await screen.type("\\delay\r");
  await screen.expect(/delay/);
  // Neither helper is installed. Both failures should leave htop usable.
  await screen.type("l");
  await screen.expect(/Could not execute 'lsof'/);
  await screen.type("q");
  await screen.expect(/Tasks:/);
  await screen.type("s");
  await screen.expect(new RegExp(`Trace of process ${child.pid} - htop --delay=5`));
  await screen.expect(/Failed to start tracer: No such file or directory/);
  await screen.type("qq");
  assert.equal((await child.status).code, 0);
  await screen.ended;
});

test("htop shows the tracer’s stderr", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), htop()), options);
  await guest.fs.writeTextFile("/usr/bin/strace", '#!/bin/sh\necho "tracing $6" >&2\n', {
    mode: 0o755,
  });
  const child = await guest.spawn(["htop"], {
    env: { TERM: "xterm", HOME: "/tmp" },
    terminal: { rows: 30, columns: 120 },
  });
  const screen = new Screen(child);
  await screen.expect(/Tasks:/);
  await screen.type("s");
  await screen.expect(/tracing \d+/);
  await screen.type("qq");
  assert.equal((await child.status).code, 0);
  await screen.ended;
});
