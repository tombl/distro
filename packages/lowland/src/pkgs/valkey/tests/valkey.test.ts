// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot_server, crowd, reader, type Server } from "../../../../test/pkgs/network.ts";
import type { TcpConnection } from "../../../network/index.ts";
import { busybox, lib, valkey } from "../../index.ts";

type Reply = string | number | null | Reply[];

/** Speaks RESP2, sending every command of a call before it reads the replies. */
function client(connection: TcpConnection) {
  const source = reader(connection);
  const writer = connection.writable.getWriter();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const reply = async (): Promise<Reply> => {
    const line = await source.line();
    const rest = line.slice(1);
    if (line[0] === "+") return rest;
    if (line[0] === ":") return Number(rest);
    if (line[0] === "-") throw new Error(rest);
    if (rest === "-1") return null;
    if (line[0] === "$") return decoder.decode(await source.bytes(Number(rest) + 2)).slice(0, -2);
    assert.equal(line[0], "*");
    const items: Reply[] = [];
    for (let i = 0; i < Number(rest); i++) items.push(await reply());
    return items;
  };
  const pipeline = async (commands: (string | number)[][]) => {
    const text = commands
      .map((words) => {
        const items = words.map((word) => `$${encoder.encode(`${word}`).length}\r\n${word}\r\n`);
        return `*${words.length}\r\n${items.join("")}`;
      })
      .join("");
    await writer.write(encoder.encode(text));
    const replies = [];
    for (const _ of commands) replies.push(await reply());
    return replies;
  };
  return {
    pipeline,
    reply,
    run: async (...words: (string | number)[]) => (await pipeline([words]))[0]!,
    close: () => writer.close(),
  };
}

const connect = async (guest: Server, port = 6379) => client(await guest.connect(port));

async function start(t: TestContext) {
  const { options } = await fixture(t);
  const guest = await boot_server(t, lib.install(busybox(), valkey()), options, { cpus: 2 });
  const serve = async (port: number, ...args: string[]) => {
    await guest.fs.mkdir(`/tmp/${port}`, { recursive: true });
    const options = `--port ${port} --dir /tmp/${port} --protected-mode no`.split(" ");
    return guest.serve(["valkey-server", ...options, ...args], port);
  };
  return { guest, serve };
}

/** Waits for a field of INFO to have a value. */
async function until(t: TestContext, db: ReturnType<typeof client>, field: RegExp) {
  while (!field.test(String(await db.run("INFO")))) {
    t.signal.throwIfAborted();
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

test("valkey stores data, runs Lua, and saves without fork()", async (t) => {
  const { guest, serve } = await start(t);
  const server = await serve(6379);
  const db = await connect(guest);
  await db.run("SET", "greeting", "héllo");
  assert.equal(await db.run("GET", "greeting"), "héllo");
  assert.equal(await db.run("RPUSH", "list", "a", "b", "c"), 3);
  assert.deepEqual(await db.run("LRANGE", "list", 0, -1), ["a", "b", "c"]);
  await db.run("ZADD", "scores", 2, "two", 1, "one");
  assert.deepEqual(await db.run("ZRANGE", "scores", 0, -1), ["one", "two"]);
  assert.equal(
    await db.run("EVAL", "return redis.call('GET', KEYS[1]) .. ARGV[1]", 1, "greeting", "!"),
    "héllo!",
  );
  await assert.rejects(db.run("LPUSH", "greeting", "x"), /WRONGTYPE/);

  const listener = await connect(guest);
  assert.deepEqual(await listener.run("SUBSCRIBE", "news"), ["subscribe", "news", 1]);
  assert.equal(await db.run("PUBLISH", "news", "today"), 1);
  assert.deepEqual(await listener.reply(), ["message", "news", "today"]);

  await db.pipeline(Array.from({ length: 5000 }, (_, i) => ["SET", `key${i}`, `value${i}`]));
  assert.equal(await db.run("BGSAVE"), "Background saving started");
  await until(t, db, /rdb_bgsave_in_progress:0[^]*rdb_last_bgsave_status:ok[^]*rdb_saves:1/);
  // It doesn't save again when it is killed, so what comes back is from BGSAVE.
  server.kill("SIGKILL");
  await server.status;
  await serve(6379);
  const again = await connect(guest);
  assert.equal(await again.run("DBSIZE"), 5003);
  assert.equal(await again.run("GET", "key4999"), "value4999");
  await assert.rejects(again.run("BGREWRITEAOF"), /can't be rewritten in background/);
  await assert.rejects(again.run("CONFIG", "SET", "appendonly", "yes"), /when the server starts/);
  await assert.rejects(again.run("CONFIG", "SET", "forkless-policy", "require-fork"), /must be/);

  // As a daemon: the command ends, and the server goes on.
  const daemon = ["valkey-server", "--daemonize", "yes", "--port", "7000", "--dir", "/tmp"];
  assert.equal((await guest.run(daemon)).status.code, 0);
  await guest.sh("until valkey-cli -p 7000 SET up yes 2>/dev/null | grep OK; do sleep 0.1; done");
});

test("valkey replicates to another server, and recovers from its log", async (t) => {
  const { guest, serve } = await start(t);
  const primary = await serve(6379, "--appendonly", "yes", "--save", "");
  const db = await connect(guest);
  await db.pipeline(Array.from({ length: 1000 }, (_, i) => ["SET", `key${i}`, `value${i}`]));
  await serve(6380, "--replicaof", "127.0.0.1", "6379");
  const copy = await connect(guest, 6380);
  await until(t, copy, /master_link_status:up/);
  await db.run("SET", "later", "too");
  assert.equal(await db.run("WAIT", 1, 5000), 1);
  assert.equal(await copy.run("DBSIZE"), 1001);
  assert.equal(await copy.run("GET", "later"), "too");

  primary.kill("SIGKILL");
  await primary.status;
  await serve(6379, "--appendonly", "yes", "--save", "");
  const recovered = await connect(guest);
  await until(t, recovered, /\nloading:0/);
  assert.equal(await recovered.run("DBSIZE"), 1001);
});

test("valkey serves 50 clients at once", async (t) => {
  const { guest, serve } = await start(t);
  await serve(6379, "--save", "");
  const time = await crowd(50, async (id, meet) => {
    const db = await connect(guest);
    await db.run("PING");
    await meet();
    for (let round = 0; round < 40; round++) {
      const value = `${id}/${round}`;
      const replies = await db.pipeline([
        ["SET", `client${id}`, value],
        ["GET", `client${id}`],
        ["INCR", "total"],
      ]);
      assert.deepEqual(replies.slice(0, 2), ["OK", value]);
    }
    await db.close();
  });
  const db = await connect(guest);
  assert.equal(await db.run("GET", "total"), "2000");
  const seen = Number(/total_connections_received:(\d+)/.exec(String(await db.run("INFO")))?.[1]);
  assert.ok(seen >= 51, `${seen} connections`);
  t.diagnostic(`6000 commands in ${Math.round(time)} ms`);

  const inside = await guest.text([
    "valkey-benchmark",
    "-c",
    "50",
    "-n",
    "20000",
    "-t",
    "set,get",
    "--csv",
  ]);
  for (const line of inside.trim().split("\n").slice(1))
    t.diagnostic(`in the guest: ${line.split(",").slice(0, 2).join(" ")} requests/s`);
});
