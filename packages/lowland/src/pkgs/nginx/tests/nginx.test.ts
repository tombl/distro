// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { gunzipSync } from "node:zlib";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot_server, crowd, http_client, http_server } from "../../../../test/pkgs/network.ts";
import { busybox, lib, nginx, openssl } from "../../index.ts";

const PAGE = `<h1>Hello</h1>\n${"The quick brown fox jumps over the lazy dog.\n".repeat(500)}`;

const CONFIG = `
error_log /dev/stderr warn;
events { worker_connections 256; }
http {
  include mime.types;
  access_log off;
  gzip on;
  gzip_types text/plain;
  # Three users of the memory that nginx's processes would share. Each needs 8
  # pages, of 64 KiB here.
  proxy_cache_path /tmp/cache keys_zone=cache:1m;
  # guestFetchHandler() ends its side after a request. nginx would take that for
  # a client that left, and give up on the proxied response.
  proxy_ignore_client_abort on;
  limit_req_zone $host zone=slow:1m rate=1r/m;
  upstream page { zone page 1m; server 192.0.2.1:9000; keepalive 8; }
  server {
    listen 80;
    root /tmp/www;
    location ~ ^/old/(\\w+)$ { return 301 /new/$1; }
    location /api/ {
      proxy_pass http://page;
      proxy_http_version 1.1;
      proxy_set_header Connection "";
    }
    location /cached/ {
      proxy_pass http://page;
      proxy_cache cache;
      proxy_cache_valid 1m;
      add_header X-Cache $upstream_cache_status;
    }
    location /slow { limit_req zone=slow; try_files /index.html =404; }
    location /status { stub_status; }
  }
}`;

/** Starts nginx, with a server that isn't in the guest behind it. */
async function start(t: TestContext) {
  const { options } = await fixture(t);
  let requests = 0;
  const api = http_server((request) => {
    requests++;
    return { body: JSON.stringify(request) };
  });
  const guest = await boot_server(t, lib.install(busybox(), nginx(), openssl()), options, {
    outside: { 9000: api },
  });
  await guest.fs.mkdir("/tmp/www");
  await guest.fs.writeTextFile("/tmp/www/index.html", PAGE);
  await guest.fs.writeTextFile("/etc/nginx/nginx.conf", CONFIG);
  const server = await guest.serve(["nginx", "-g", "daemon off;"], 80);
  return { guest, server, requests: () => requests };
}

test("nginx serves files, and proxies to a server outside the guest", async (t) => {
  const { guest, server, requests } = await start(t);
  const get = async (path: string, init?: RequestInit) =>
    guest.http(80)(new Request(`http://app.test${path}`, { redirect: "manual", ...init }));

  const page = await get("/");
  assert.equal(page.headers.get("content-type"), "text/html");
  assert.equal(await page.text(), PAGE);
  assert.equal((await get("/missing")).status, 404);
  const part = await get("/", { headers: { Range: "bytes=4-8" } });
  assert.deepEqual([part.status, await part.text()], [206, "Hello"]);
  // The rewrite module, with PCRE2.
  assert.equal((await get("/old/page")).headers.get("location"), "http://app.test/new/page");

  const posted = await get("/api/x", { method: "POST", body: "data" });
  assert.deepEqual(await posted.json(), { pathname: "/api/x", body: "data" });

  const before = requests();
  const caches = [];
  for (let i = 0; i < 3; i++) caches.push((await get("/cached/a")).headers.get("x-cache"));
  assert.deepEqual(caches, ["MISS", "HIT", "HIT"]);
  assert.equal(requests() - before, 1);
  assert.deepEqual([(await get("/slow")).status, (await get("/slow")).status], [200, 503]);

  // Nothing would serve with a new configuration, so it keeps the old one.
  await guest.fs.writeTextFile("/etc/nginx/nginx.conf", CONFIG.replace("/new/", "/newer/"));
  await guest.text(["nginx", "-s", "reload"]);
  assert.equal((await get("/old/page")).headers.get("location"), "http://app.test/new/page");
  await guest.text(["nginx", "-s", "quit"]);
  assert.equal((await server.status).code, 0);

  // As a daemon, which it is unless told otherwise. A log on standard error
  // would keep that open, and the command would never seem to end.
  await guest.sh("sed -i 's|/dev/stderr|/tmp/log|' /etc/nginx/nginx.conf");
  await guest.text(["nginx"]);
  assert.equal((await get("/old/page")).headers.get("location"), "http://app.test/newer/page");
  await guest.text(["nginx", "-s", "quit"]);
  await guest.sh("while [ -e /run/nginx.pid ]; do sleep 0.1; done");
});

test("nginx answers 50 clients at once", async (t) => {
  const { guest } = await start(t);
  let active = 0;
  const time = await crowd(50, async (id, meet) => {
    const client = await http_client(await guest.connect(80));
    for (let round = 0; round < 20; round++) {
      const plain = await client.get("/");
      assert.deepEqual([plain.status, plain.text], [200, PAGE]);
      if (round === 0) {
        await meet();
        const { text } = await client.get("/status");
        active = Math.max(active, Number(/Active connections: (\d+)/.exec(text)?.[1]));
      }
      const packed = await client.get("/", { "Accept-Encoding": "gzip" });
      assert.equal(packed.headers.get("content-encoding"), "gzip");
      assert.equal(gunzipSync(packed.body).toString(), PAGE);
      const proxied = await client.get(`/api/${id}/${round}`);
      assert.deepEqual(JSON.parse(proxied.text), { pathname: `/api/${id}/${round}`, body: "" });
    }
    await client.close();
  });
  assert.ok(active >= 50, `nginx saw ${active} connections at once`);
  t.diagnostic(`3000 requests in ${Math.round(time)} ms`);
});

test("nginx has TLS and HTTP/2, and refuses to run more processes", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot_server(t, lib.install(busybox(), nginx(), openssl()), options);
  await guest.sh(`
    cd /tmp
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 \
      -keyout key.pem -out cert.pem -subj /CN=localhost 2>/dev/null
    cat > tls.conf <<'END'
events {}
http { server {
  listen 443 ssl; http2 on;
  ssl_certificate /tmp/cert.pem; ssl_certificate_key /tmp/key.pem;
  location / { return 200 "over $ssl_protocol\\n"; }
} }
END`);
  await guest.serve(["nginx", "-c", "/tmp/tls.conf", "-g", "daemon off;"], 443);
  const session = await guest.sh(
    `{ printf 'GET / HTTP/1.1\\r\\nHost: x\\r\\nConnection: close\\r\\n\\r\\n'; sleep 1; } |
      openssl s_client -quiet -connect 127.0.0.1:443 2>/dev/null`,
  );
  assert.match(session, /^HTTP\/1\.1 200 OK[^]*over TLSv1\.3\n$/);
  const h2 = await guest.sh(
    "openssl s_client -alpn h2 -connect 127.0.0.1:443 </dev/null 2>/dev/null",
  );
  assert.match(h2, /ALPN protocol: h2/);

  const forking = await guest.run(["nginx", "-c", "/tmp/tls.conf", "-g", "master_process on;"]);
  assert.equal(forking.status.code, 1);
  assert.match(new TextDecoder().decode(forking.stderr), /not supported on this platform/);
});
