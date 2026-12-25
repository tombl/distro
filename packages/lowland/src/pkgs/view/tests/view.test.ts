// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { exec, host, merge, tree } from "../../../build/index.ts";
import { Screen } from "../../../../test/guest/screen.ts";
import { lib, view } from "../../index.ts";

test("view asks the display for a page and waits until it closes", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, view(), options);
  let shown = "";
  let close = () => {};
  const closed = new Promise<void>((resolve) => (close = resolve));
  const { promise: opened, resolve: open } = Promise.withResolvers<void>();
  guest.vsock.listen(7000, async (display) => {
    const decoder = new TextDecoder();
    while (!shown.endsWith("\n")) {
      const chunk = await display.read();
      if (chunk.length === 0) break;
      shown += decoder.decode(chunk, { stream: true });
    }
    open();
    await closed;
  });

  const child = await guest.spawn(["view", "http://localhost:8080/"], {
    env: { LOWLAND_DISPLAY: "vsock:2:7000" },
  });
  let running = true;
  void child.status.then(() => (running = false));
  await opened;
  assert.equal(shown, "http://localhost:8080/\n");
  assert.ok(running);
  close();
  assert.equal((await child.status).code, 0);

  const { status, stderr } = await guest.run(["view", "http://localhost/"]);
  assert.equal(status.code, 1);
  assert.match(new TextDecoder().decode(stderr), /no vsock display/);

  const elsewhere = await guest.run(["view", "https://example.com/"]);
  assert.equal(elsewhere.status.code, 2);
  assert.match(new TextDecoder().decode(elsewhere.stderr), /expected a URL on localhost/);
});

test("view reaches a display in the same machine, and no other socket", async (t) => {
  const { options } = await fixture(t);
  const display = exec({
    label: "view-display",
    root: merge(lib.seed, tree({ "/display.c": host(new URL("./display.c", import.meta.url)) })),
    env: lib.BUILD_ENV,
    argv: ["cc", "-Wall", "-Wextra", "-Werror", "-o", "/out", "/display.c"],
  });
  const guest = await boot(t, merge(view(), tree({ "/display": display })), options);
  const show = (address: string) =>
    guest.run(["view", "http://localhost/"], { env: { LOWLAND_DISPLAY: address } });

  // Something listens here, but it isn't named like a display.
  const other = await guest.spawn(["/display", "/tmp/service"]);
  const waiting = new Screen(other);
  await waiting.expect(/ready\n/);
  for (const address of [
    "unix:/tmp/service",
    "unix:/tmp/../tmp/display-1",
    "unix:/tmp/display-x",
  ]) {
    const { status, stderr } = await show(address);
    assert.equal(status.code, 1, address);
    assert.match(new TextDecoder().decode(stderr), /Invalid argument/);
  }
  await other.close();
  await waiting.ended;

  const child = await guest.spawn(["/display", "/tmp/display-1"]);
  const screen = new Screen(child);
  await screen.expect(/ready\n/);
  assert.equal((await show("unix:/tmp/display-1")).status.code, 0);
  await screen.expect(/^http:\/\/localhost\/\n/);
  assert.equal((await child.status).code, 0);
  await screen.ended;
});
