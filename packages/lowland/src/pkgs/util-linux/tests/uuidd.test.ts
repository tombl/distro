// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import type { System } from "../../../../test/pkgs/guest.ts";
import {
  exists,
  has_signals,
  kill,
  process_status,
  read,
  settled,
  start,
  until,
} from "./helpers.ts";

const SOCKET = "/tmp/uuidd.sock";
const PIDFILE = "/tmp/uuidd.pid";
const SERVER = ["uuidd", "-s", SOCKET, "-p", PIDFILE];

// uuidd makes both files before it blocks the signals that it reads from a
// descriptor. Until then it ignores SIGALRM, and the others kill it.
const ready = (guest: System) =>
  until("uuidd to serve", async () => {
    const pid = parseInt(await read(guest, PIDFILE));
    if (!pid || !(await exists(guest, SOCKET))) return undefined;
    const status = await process_status(guest, pid);
    const blocked = status && has_signals(status.blocked, "HUP", "INT", "PIPE", "ALRM", "TERM");
    return blocked ? pid : undefined;
  });

const ask = (guest: System, ...args: string[]) => guest.text(["uuidd", "-s", SOCKET, ...args]);

async function answers(guest: System, option: "-r" | "-t") {
  const version = option === "-r" ? 4 : 1;
  assert.match(
    await ask(guest, option),
    new RegExp(`^[0-9a-f]{8}-[0-9a-f]{4}-${version}[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\n$`),
  );
}

async function cleaned_up(guest: System) {
  for (const path of [SOCKET, PIDFILE]) assert.equal(await exists(guest, path), false, path);
}

test("uuidd serves UUIDs", async (t) => {
  const guest = await start(t);
  // It keeps its clock's state here.
  await guest.fs.mkdir("/var/lib/libuuid", { recursive: true });

  await t.test("in the foreground, until SIGTERM", { timeout: 10_000 }, async () => {
    const server = await guest.spawn([...SERVER, "-F"]);
    const pid = await ready(guest);
    assert.equal(pid, server.pid);
    await answers(guest, "-r");
    await answers(guest, "-t");
    assert.match(await ask(guest, "-r", "-n", "3"), /^List of UUIDs:\n(.+\n){3}$/);

    await kill(guest, "PIPE", pid);
    await settled(guest, pid);
    await answers(guest, "-r");

    await server.kill();
    assert.deepEqual(await server.status, { success: true, code: 0, signal: null });
    await cleaned_up(guest);
  });

  await t.test("in the foreground, until SIGALRM", { timeout: 10_000 }, async () => {
    const server = await guest.spawn([...SERVER, "-F"]);
    await kill(guest, "ALRM", await ready(guest));
    assert.deepEqual(await server.status, { success: true, code: 0, signal: null });
    await cleaned_up(guest);
  });

  await t.test("until nobody has asked for a while", { timeout: 10_000 }, async () => {
    const server = await guest.spawn([...SERVER, "-F", "-T", "1"]);
    await ready(guest);
    assert.deepEqual(await server.status, { success: true, code: 0, signal: null });
    await cleaned_up(guest);
  });

  // In milliseconds, this wraps to less than nothing.
  await t.test("with a timeout longer than poll() can take", { timeout: 10_000 }, async () => {
    const server = await guest.spawn([...SERVER, "-F", "-T", "4294967295"]);
    const pid = await ready(guest);
    await settled(guest, pid);
    await answers(guest, "-r");
    await server.kill();
    assert.deepEqual(await server.status, { success: true, code: 0, signal: null });
    await cleaned_up(guest);
  });

  const ended = (pid: number) =>
    until("uuidd to end", async () => {
      const status = await process_status(guest, pid);
      return !status || status.state === "Z";
    });

  for (const signal of ["HUP", "INT"]) {
    await t.test(`as a daemon, until SIG${signal}`, { timeout: 10_000 }, async () => {
      await guest.text(SERVER);
      const pid = await ready(guest);
      await kill(guest, signal, pid);
      await ended(pid);
      await cleaned_up(guest);
    });
  }

  await t.test("as a daemon, until uuidd -k", { timeout: 10_000 }, async () => {
    await guest.text(SERVER);
    const pid = await ready(guest);
    // Orphans go to init, or to the guest agent's session, which has the same
    // name. The process that started the daemon can still be ending.
    await until("the daemon to be an orphan", async () => {
      const parent = (await process_status(guest, pid))?.parent;
      return (await read(guest, `/proc/${parent}/comm`)) === "init\n";
    });
    const session = (await read(guest, `/proc/${pid}/stat`)).split(" ")[5];
    assert.notEqual(Number(session), pid);
    assert.equal(await guest.fs.readLink(`/proc/${pid}/cwd`), "/");
    for (const fd of [0, 1, 2])
      assert.equal(await guest.fs.readLink(`/proc/${pid}/fd/${fd}`), "/dev/null");
    await answers(guest, "-r");
    await answers(guest, "-t");
    await ask(guest, "-k");
    await ended(pid);
    await cleaned_up(guest);
  });
});
