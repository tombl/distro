// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { gunzipSync } from "node:zlib";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { bootServer, crowd, httpClient } from "../../../../test/pkgs/network.ts";
import { httpToFetch } from "../../../network/index.ts";
import { busybox, lib, lighttpd } from "../../index.ts";

const PAGE = `<h1>Hello</h1>\n${"The quick brown fox jumps over the lazy dog.\n".repeat(500)}`;

const CONFIG = `
server.document-root = "/tmp/www"
server.port = 80
server.modules = ( "mod_rewrite", "mod_access", "mod_deflate", "mod_cgi", "mod_proxy",
  "mod_status", "mod_auth", "mod_authn_file" )
index-file.names = ( "index.html" )
mimetype.assign = ( ".html" => "text/html" )
deflate.mimetypes = ( "text/html" )
deflate.allowed-encodings = ( "gzip" )
url.rewrite-once = ( "^/old/([a-z]+)$" => "/$1.html" )
status.status-url = "/status"
$HTTP["url"] =~ "^/cgi/" { cgi.assign = ( ".sh" => "/bin/sh" ) }
$HTTP["url"] =~ "^/api/" { proxy.server = ( "" => ( ( "host" => "192.0.2.1", "port" => 9000 ) ) ) }
$HTTP["url"] =~ "^/private/" {
  auth.backend = "plain"
  auth.backend.plain.userfile = "/tmp/users"
  auth.require = ( "" => ( "method" => "basic", "realm" => "test", "require" => "valid-user" ) )
}
`;

async function start(t: TestContext) {
  const { options } = await fixture(t);
  const guest = await bootServer(t, lib.install(busybox(), lighttpd()), options);
  const upstream = guest.router.listenTcp(
    9000,
    httpToFetch((request) => Response.json({ pathname: new URL(request.url).pathname })),
  );
  t.after(() => upstream[Symbol.dispose]());
  await guest.sh("mkdir -p /tmp/www/cgi /tmp/www/private; echo secret > /tmp/www/private/a");
  await guest.fs.writeTextFile("/tmp/www/index.html", PAGE);
  await guest.fs.writeTextFile("/tmp/users", "tom:pass\n");
  await guest.fs.writeTextFile(
    "/tmp/www/cgi/hello.sh",
    `echo "Content-Type: text/plain"\necho\necho "$REQUEST_METHOD $QUERY_STRING $(cat)"\n`,
  );
  await guest.fs.writeTextFile("/tmp/lighttpd.conf", CONFIG);
  const server = await guest.serve(["lighttpd", "-D", "-f", "/tmp/lighttpd.conf"], 80);
  return { guest, server };
}

test("lighttpd serves files, runs CGI programs and proxies", async (t) => {
  const { guest, server } = await start(t);
  const get = async (path: string, init?: RequestInit) =>
    guest.http(80)(new Request(`http://app.test${path}`, init));

  const page = await get("/old/index");
  assert.equal(page.headers.get("content-type"), "text/html");
  assert.equal(await page.text(), PAGE);
  assert.equal((await get("/missing")).status, 404);
  assert.equal(
    await (await get("/cgi/hello.sh?a=b", { method: "POST", body: "data" })).text(),
    "POST a=b data\n",
  );
  assert.deepEqual(await (await get("/api/x")).json(), { pathname: "/api/x" });
  assert.equal((await get("/private/a")).status, 401);
  const headers = { Authorization: `Basic ${btoa("tom:pass")}` };
  assert.equal(await (await get("/private/a", { headers })).text(), "secret\n");

  server.kill("SIGINT");
  assert.equal((await server.status).code, 0);
});

test("lighttpd answers 50 clients at once", async (t) => {
  const { guest } = await start(t);
  const time = await crowd(50, async (id, meet) => {
    const client = await httpClient(await guest.connect(80));
    for (let round = 0; round < 20; round++) {
      const plain = await client.get("/");
      assert.deepEqual([plain.status, plain.text], [200, PAGE]);
      if (round === 0) await meet();
      const packed = await client.get("/", { "Accept-Encoding": "gzip" });
      assert.equal(packed.headers.get("content-encoding"), "gzip");
      assert.equal(gunzipSync(packed.body).toString(), PAGE);
      const proxied = await client.get(`/api/${id}/${round}`);
      assert.deepEqual(JSON.parse(proxied.text), { pathname: `/api/${id}/${round}` });
    }
    await client.close();
  });
  t.diagnostic(`3000 requests in ${Math.round(time)} ms`);
});
