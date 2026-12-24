// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { build, exec, select, tree } from "../../../build/index.ts";
import { apkTools, busybox, caCertificates, lib } from "../../index.ts";

test("apk installs the CA bundle through a package with only dependencies", async (t) => {
  const { options } = await fixture(t);
  const base = lib.pkg(() => ({
    name: "base",
    version: "1",
    description: "Needs the certificates",
    license: "MIT",
    runtimeDeps: [caCertificates()],
  }));
  const repo = lib.apk.repository([base(), caCertificates()]);
  const bundle = select(caCertificates(), "/etc/ssl/cert.pem");
  const install = exec({
    root: tree({
      "/": lib.install(busybox(), apkTools()),
      "/repo": repo,
      "/bundle.pem": bundle,
    }),
    env: lib.BUILD_ENV,
    argv: [
      "sh",
      "-ec",
      `
      mkdir /tmp/root
      apk --root /tmp/root --initdb --allow-untrusted --no-network --arch wasm32 \
        --repository /repo/wasm32/Packages.adb add base
      cmp /bundle.pem /tmp/root/etc/ssl/cert.pem
      cat /tmp/root/etc/ssl/cert.pem > /out
    `,
    ],
  });
  const result = await build(install, options);
  assert.match(await (await result.read()).text(), /-----BEGIN CERTIFICATE-----/);
});
