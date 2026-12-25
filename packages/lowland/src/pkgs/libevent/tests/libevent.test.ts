// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { build, exec, host, tree, union } from "../../../build/index.ts";
import { lib, libevent } from "../../index.ts";

test("a program waits for timers, signals and sockets", async (t) => {
  const { options } = await fixture(t);
  const output = await build(
    exec({
      label: "libevent-test",
      root: union(
        lib.seed,
        libevent().dev,
        tree({ "/test/events.c": host(new URL("./events.c", import.meta.url)) }),
      ),
      env: lib.BUILD_ENV,
      argv: [
        "sh",
        "-ec",
        `cc -Wall -Wextra -Wno-unused-parameter -Werror -o /tmp/events /test/events.c -levent_core
for avoid in "" epoll "epoll poll"; do /tmp/events $avoid; done >/out`,
      ],
    }),
    options,
  );
  const events = "timer\nsignal 10\nread hello\n";
  assert.equal(
    await (await output.read()).text(),
    ["epoll", "poll", "select"].map((method) => `${method}\n${events}`).join(""),
  );
});
