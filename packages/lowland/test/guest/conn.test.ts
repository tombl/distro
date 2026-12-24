// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { GuestSession } from "../../src/guest/conn.ts";
import type { VsockConnection, VsockDevice } from "../../src/devices/vsock.ts";

// Echo the greeting, supply a session epoll descriptor and leave the session
// open. Count actual lane connections independently of the pool.
function transport() {
  const lanes = new Set<VsockConnection>();
  const end = Promise.withResolvers<Uint8Array>();
  const device = {
    async connect(port: number) {
      let echo: Uint8Array;
      const conn: VsockConnection = {
        async write(data) {
          echo = data;
        },
        async readExactly(length) {
          if (length === 8) return echo;
          if (length === 4) return Uint8Array.of(5, 0, 0, 0);
          return end.promise;
        },
        read: () => end.promise,
        close() {
          if (port === 1024) end.resolve(new Uint8Array());
          else assert.ok(lanes.delete(conn), "closed a lane twice");
        },
      };
      if (port === 1025) lanes.add(conn);
      return conn;
    },
  } as VsockDevice;
  return { device, lanes, end };
}

test("a burst can exceed the idle pool and a reused lane survives its former expiry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { device, lanes } = transport();
  const session = await GuestSession.connect(device);
  const occupied = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const calls = Array.from({ length: 12 }, () =>
    session.exchange(async () => {
      if (lanes.size === 12) occupied.resolve();
      await release.promise;
    }),
  );
  await occupied.promise;
  release.resolve();
  await Promise.all(calls);
  assert.equal(lanes.size, 8);

  t.mock.timers.tick(100);
  const acquired = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const first = session.exchange(() => finish.promise);
  const slow = session.exchange(async () => {
    acquired.resolve();
    await finish.promise;
  });
  await acquired.promise;
  t.mock.timers.tick(100);
  assert.equal(lanes.size, 2, "both busy lanes remain");
  finish.resolve();
  await Promise.all([first, slow]);
  assert.equal(lanes.size, 2);
  // Steady serial work should leave the spare alone long enough to expire.
  for (let i = 0; i < 4; i++) {
    t.mock.timers.tick(40);
    await session.exchange(async () => {});
  }
  assert.equal(lanes.size, 1);
  session.close();
  assert.equal(lanes.size, 0);
  t.mock.timers.tick(1000);
});

test("a partial readiness record ends the session and all its lanes", async () => {
  const { device, end, lanes } = transport();
  const session = await GuestSession.connect(device);
  await session.exchange(async () => {});
  end.resolve(new Uint8Array(11));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(session.dead, true);
  assert.equal(lanes.size, 0);
  await assert.rejects(
    session.exchange(async () => {}),
    /truncated guest readiness event/,
  );
});

test("the session ending ends a call that waits for a connection", async () => {
  const { device, end } = transport();
  const session = await GuestSession.connect(device);
  let cancelled = false;
  // The guest never answers the pool's connection, which has no deadline.
  device.connect = (_port, { signal } = {}) =>
    new Promise((_resolve, reject) => {
      signal!.addEventListener("abort", () => {
        cancelled = true;
        reject(signal!.reason);
      });
    });
  const call = assert.rejects(
    session.exchange(async () => {}),
    /guest session closed/,
  );
  end.resolve(new Uint8Array());
  await call;
  assert.equal(cancelled, true);
});
