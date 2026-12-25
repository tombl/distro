// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { bootServer, crowd, httpClient, reader } from "../../../../test/pkgs/network.ts";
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
  server one 192.0.2.1:9001 check inter 200ms fall 1 rise 1
  server two 192.0.2.1:9002 check inter 200ms fall 1 rise 1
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
async function start(t: TestContext) {
  const { options } = await fixture(t);
  const guest = await bootServer(t, lib.install(busybox(), haproxy()), options);
  const healthy = { one: true, two: true };
  const counts = { one: 0, two: 0 };
  for (const [port, name] of [
    [9001, "one"],
    [9002, "two"],
  ] as const) {
    // Unlike httpToFetch(), this keeps connections, for HAProxy to use again.
    const server = guest.router.listenTcp(port, async (connection) => {
      const source = reader(connection);
      const writer = connection.writable.getWriter();
      for (;;) {
        const [, pathname] = (await source.line()).split(" ");
        while ((await source.line()) !== "");
        let status = "200 OK";
        let body = "";
        if (pathname === "/health") {
          if (!healthy[name]) status = "503 Service Unavailable";
        } else {
          counts[name]++;
          body = JSON.stringify({ name, pathname });
        }
        await writer.write(
          new TextEncoder().encode(
            `HTTP/1.1 ${status}\r\nCache-Control: max-age=60\r\nContent-Length: ${body.length}\r\n\r\n${body}`,
          ),
        );
      }
    });
    t.after(() => server[Symbol.dispose]());
  }
  await guest.fs.writeTextFile("/tmp/haproxy.cfg", CONFIG);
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
  const daemon = await guest.run(["haproxy", "-D", "-f", "/tmp/haproxy.cfg"]);
  assert.equal(daemon.status.code, 1);
  assert.match(new TextDecoder().decode(daemon.stderr), /Cannot fork/);
});

test("haproxy serves 50 clients at once", async (t) => {
  const { guest, counts } = await start(t);
  const time = await crowd(50, async (id, meet) => {
    const client = await httpClient(await guest.connect(80));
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
