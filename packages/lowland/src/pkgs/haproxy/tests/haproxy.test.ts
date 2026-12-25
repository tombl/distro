// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot_server, crowd, http_client, http_server } from "../../../../test/pkgs/network.ts";
import { busybox, haproxy, lib } from "../../index.ts";

const CONFIG = `
global
  log stderr format raw local0 notice
defaults
  mode http
  timeout connect 5s
  timeout client 30s
  timeout server 30s
cache pages
  total-max-size 1
  max-age 60
frontend web
  bind :80
  stats enable
  stats uri /stats
  compression algo gzip
  compression type text/plain
  http-request return status 200 content-type text/plain string "own\\n" if { path /own }
  http-request redirect location /new/%[path,regsub(^/old/,)] if { path_reg ^/old/\\w+$ }
  use_backend cached if { path_beg /cached/ }
  default_backend pages
backend pages
  balance roundrobin
  option httpchk GET /health
  server one 192.0.2.1:9001 check inter 1s fall 1 rise 1
  server two 192.0.2.1:9002 check inter 1s fall 1 rise 1
backend cached
  http-request cache-use pages
  http-response cache-store pages
  server one 192.0.2.1:9001
frontend raw
  mode tcp
  bind :81
  default_backend raw_page
backend raw_page
  mode tcp
  server one 192.0.2.1:9001
`;

/** Starts HAProxy, with two servers that aren't in the guest behind it. */
async function start(t: TestContext, config = CONFIG) {
  const { options } = await fixture(t);
  const healthy = { one: true, two: true };
  const counts = { one: 0, two: 0 };
  const pages = (name: "one" | "two") =>
    http_server(({ pathname }) => {
      if (pathname === "/health")
        return { status: healthy[name] ? "200 OK" : "503 Service Unavailable" };
      counts[name]++;
      return {
        headers: { "Cache-Control": "max-age=60" },
        body: JSON.stringify({ name, pathname }),
      };
    });
  const guest = await boot_server(t, lib.install(busybox(), haproxy()), options, {
    outside: { 9001: pages("one"), 9002: pages("two") },
  });
  await guest.fs.writeTextFile("/tmp/haproxy.cfg", config);
  const server = await guest.serve(["haproxy", "-db", "-f", "/tmp/haproxy.cfg"], 80);
  return { guest, server, healthy, counts };
}

test("haproxy balances, checks and caches servers outside the guest", async (t) => {
  const { guest, server, healthy, counts } = await start(t);
  const get = async (path: string, port = 80) =>
    guest.http(port)(new Request(`http://app.test${path}`, { redirect: "manual" }));
  const name = async () => ((await (await get("/x")).json()) as { name: string }).name;

  assert.equal(await (await get("/own")).text(), "own\n");
  assert.equal((await get("/old/page")).headers.get("location"), "/new/page");
  assert.deepEqual(new Set([await name(), await name()]), new Set(["one", "two"]));
  assert.equal(((await (await get("/raw", 81)).json()) as { name: string }).name, "one");

  counts.one = 0;
  for (let i = 0; i < 3; i++) await (await get("/cached/a")).text();
  assert.equal(counts.one, 1);

  healthy.one = false;
  const status = async () => (await get("/stats;csv")).text();
  while (!/^pages,one,.*,DOWN,/m.test(await status())) t.signal.throwIfAborted();
  assert.deepEqual([await name(), await name(), await name()], ["two", "two", "two"]);

  server.kill("SIGUSR1");
  assert.equal((await server.status).code, 0);

  // As a daemon: the command ends when the server is ready.
  await guest.sh("haproxy -D -p /tmp/pid -f /tmp/haproxy.cfg 2>&1");
  assert.equal(await (await get("/own")).text(), "own\n");
  await guest.sh(
    "kill -USR1 $(cat /tmp/pid); while kill -0 $(cat /tmp/pid) 2>/dev/null; do sleep 0.1; done",
  );

  // As a master, which starts a worker for each new configuration.
  const master = await guest.serve(["haproxy", "-W", "-f", "/tmp/haproxy.cfg"], 80);
  assert.equal(await (await get("/own")).text(), "own\n");
  await guest.fs.writeTextFile("/tmp/haproxy.cfg", CONFIG.replace('"own', '"new'));
  master.kill("SIGUSR2");
  while ((await (await get("/own")).text()) !== "new\n") t.signal.throwIfAborted();
  master.kill("SIGTERM");
  assert.equal((await master.status).code, 0);

  await guest.fs.writeTextFile("/tmp/check.cfg", "global\n  external-check\n");
  const refused = await guest.run(["haproxy", "-c", "-f", "/tmp/check.cfg"]);
  assert.equal(refused.status.code, 1);
  assert.match(new TextDecoder().decode(refused.stderr), /not supported on this platform/);
});

test("haproxy serves 50 clients at once", async (t) => {
  // Without its checks, which a busy machine can be too slow for.
  const { guest, counts } = await start(t, CONFIG.replaceAll(/ check .*/g, ""));
  const time = await crowd(50, async (id, meet) => {
    const client = await http_client(await guest.connect(80));
    for (let round = 0; round < 40; round++) {
      const { status, text } = await client.get(`/${id}/${round}`);
      assert.deepEqual([status, JSON.parse(text).pathname], [200, `/${id}/${round}`]);
      if (round === 0) await meet();
    }
    await client.close();
  });
  assert.deepEqual(counts, { one: 1000, two: 1000 });
  t.diagnostic(`2000 requests in ${Math.round(time)} ms`);
});
