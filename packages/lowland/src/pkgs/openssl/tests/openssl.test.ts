// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { exec, host, merge, tree } from "../../../build/index.ts";
import { lib, openssl } from "../../index.ts";

test("openssl hashes, makes random numbers, and signs and verifies", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, openssl(), options);
  assert.match(await guest.text(["openssl", "version"]), /^OpenSSL 3\.5\.10 /);
  assert.equal(await guest.text(["openssl", "version", "-d"]), 'OPENSSLDIR: "/etc/ssl"\n');
  assert.ok((await guest.fs.stat("/etc/ssl/openssl.cnf")).size > 0);
  assert.ok((await guest.fs.stat("/etc/ssl/cert.pem")).size > 0);

  await guest.fs.writeTextFile("/tmp/msg", "abc");
  // The FIPS 180 test vector.
  assert.equal(
    await guest.text(["openssl", "dgst", "-sha256", "-r", "msg"]),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad *msg\n",
  );
  assert.match(await guest.text(["openssl", "rand", "-hex", "16"]), /^[0-9a-f]{32}\n$/);

  const key = "openssl ecparam -name prime256v1 -genkey -noout -out key.pem";
  await guest.text(key.split(" "));
  const request = "openssl req -new -x509 -key key.pem -out cert.pem -days 1 -subj /CN=selftest";
  await guest.text(request.split(" "));
  assert.equal(
    await guest.text(["openssl", "verify", "-CAfile", "cert.pem", "cert.pem"]),
    "cert.pem: OK\n",
  );
});

test("a program completes a TLS handshake", async (t) => {
  const { options } = await fixture(t);
  const program = exec({
    label: "openssl-link",
    root: merge(
      lib.seed,
      openssl().dev,
      tree({ "/handshake.c": host(new URL("./handshake.c", import.meta.url)) }),
    ),
    env: lib.BUILD_ENV,
    argv: "cc -Wall -Wextra -Werror -o /out /handshake.c -lssl -lcrypto".split(" "),
  });
  const guest = await boot(t, tree({ "/handshake": program }), options);
  assert.equal(await guest.text(["/handshake"]), "negotiated TLSv1.3\nhandshake ok\n");
});
