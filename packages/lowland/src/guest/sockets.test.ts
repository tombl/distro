// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { bootMachine } from "../machine/index.ts";
import { connect_session } from "./agent.ts";
import { guestAgent } from "./index.ts";
import { GuestFd, syscall } from "./syscalls.ts";

// From include/uapi/asm-generic/unistd.h and socket.h, and include/linux/socket.h.
const socket = 198;
const setsockopt = 208;
const SOL_SOCKET = 1;
const SO_ZEROCOPY = 60;
const AF_INET = 2;
const AF_VSOCK = 40;
const SOCK_STREAM = 1;
const SOCK_DGRAM = 2;

// Programs that ask for it send the normal way when they can't have it. No
// program in the test system does, so the agent makes the calls.
test("sockets refuse MSG_ZEROCOPY, which needs a program's pages", async (t) => {
  const agent = guestAgent();
  const machine = await bootMachine({ cpus: 1, devices: [agent] });
  try {
    const session = await connect_session(agent.vsock, t.signal);
    for (const [name, family, type] of [
      ["TCP", AF_INET, SOCK_STREAM],
      ["UDP", AF_INET, SOCK_DGRAM],
      ["vsock", AF_VSOCK, SOCK_STREAM],
    ] as const) {
      const { ret } = await syscall(session, socket, family, type, 0);
      const fd = new GuestFd(session, Number(ret));
      const on = { in: new Uint8Array([1, 0, 0, 0]) };
      await assert.rejects(
        syscall(session, setsockopt, fd, SOL_SOCKET, SO_ZEROCOPY, on, 4),
        { code: "EOPNOTSUPP" },
        name,
      );
      await fd.close();
    }
  } finally {
    await machine.close();
  }
});
