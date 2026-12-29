// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { X509Certificate } from "node:crypto";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { build } from "../../../build/index.ts";
import { caCertificates } from "../../index.ts";

test("the bundle has Mozilla's roots for TLS servers", async (t) => {
  const { options } = await fixture(t);
  const result = await build(caCertificates(), options);
  const bundle = await (await result.read("/etc/ssl/cert.pem")).text();
  const blocks = bundle.match(/-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/g) ?? [];
  const roots = blocks.map((pem) => new X509Certificate(pem));
  // The number of CKT_NSS_TRUSTED_DELEGATOR entries for server authentication.
  assert.equal(roots.length, 118);
  assert.equal(new Set(roots.map((root) => root.fingerprint256)).size, 118);
  assert.ok(roots.every((root) => root.ca));
  // ISRG Root X1, which signs Let's Encrypt's certificates.
  const isrg =
    "96:BC:EC:06:26:49:76:F3:74:60:77:9A:CF:28:C5:A7:CF:E8:A3:C0:AA:E1:1A:8F:FC:EE:05:C0:BD:DF:08:C6";
  assert.ok(roots.some((root) => root.fingerprint256 === isrg));
});
