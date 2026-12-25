// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { serve_https } from "../../../../test/pkgs/https.ts";
import { exec, file, merge, tree } from "../../../build/index.ts";
import { curl, lib, openssl } from "../../index.ts";

const DATA = Array.from({ length: 200 }, (_, i) => `line ${i} the quick brown fox\n`).join("");

test("curl transfers files, and trusts the system's certificates", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(curl(), openssl()), options);
  const version = await guest.text(["curl", "--version"]);
  assert.match(version, /^curl 8\.21\.0 .*OpenSSL\/3\.5\.10 zlib/);
  assert.match(version, /^Protocols: (?=.*\bfile\b)(?=.*\bhttp\b)(?=.*\bhttps\b)/m);

  await guest.fs.mkdir("/tmp/www");
  await guest.fs.writeTextFile("/tmp/www/data", DATA);
  assert.equal(await guest.text(["curl", "-sS", "file:///tmp/www/data"]), DATA);

  await guest.text(["ip", "link", "set", "lo", "up"]);
  await guest.spawn(["httpd", "-f", "-p", "127.0.0.1:8080", "-h", "/tmp/www"]);
  await guest.listening(8080);
  assert.equal(await guest.text(["curl", "-sS", "http://127.0.0.1:8080/data"]), DATA);
  // wcurl names the file after the URL.
  await guest.text(["wcurl", "--curl-options=-sS", "http://127.0.0.1:8080/data"]);
  assert.equal(await guest.fs.readTextFile("/tmp/data"), DATA);

  const server = await serve_https(guest, "/tmp/www", 8443);
  const url = "https://127.0.0.1:8443/data";
  const refused = await guest.run(["curl", "-sS", url]);
  // CURLE_PEER_FAILED_VERIFICATION
  assert.equal(refused.status.code, 60);
  await server.trust();
  assert.equal(await guest.text(["curl", "-sS", url]), DATA);
});

test("a program links libcurl with the flags curl-config prints", async (t) => {
  const { options } = await fixture(t);
  const program = exec({
    label: "curl-link",
    root: merge(
      lib.seed,
      curl().dev,
      tree({
        "/version.c": file(`#include <curl/curl.h>
#include <stdio.h>
int main(void) { return puts(curl_version()) < 0 || curl_global_init(CURL_GLOBAL_ALL); }
`),
      }),
    ),
    env: lib.BUILD_ENV,
    argv: ["sh", "-ec", "cc -o /out /version.c $(curl-config --cflags --static-libs)"],
  });
  const guest = await boot(t, tree({ "/version": program }), options);
  assert.match(await guest.text(["/version"]), /^libcurl\/8\.21\.0 OpenSSL\/3\.5\.10/);
});
