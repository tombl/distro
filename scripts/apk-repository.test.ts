// SPDX-License-Identifier: MIT
// Installs from the repository as low.land serves it. Build the site first.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { fixture } from "../packages/lowland/test/pkgs/fixture.ts";
import { boot } from "../packages/lowland/test/pkgs/guest.ts";
import { host, merge, tree } from "../packages/lowland/src/build/index.ts";
import { apkTools, busybox, lib } from "../packages/lowland/src/pkgs/index.ts";
import { published } from "./apk-repository.ts";
import { write } from "./build.ts";

test("every package can be installed beside the others, from a signed repository", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "apk-repository-"));
  t.after(() => rm(directory, { recursive: true }));
  const packages = published();
  await write(lib.apk.repository(packages), join(directory, "apk"));
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const signed = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "apk-sign.ts"), join(directory, "apk/wasm32/Packages.adb")],
    {
      env: { ...process.env, APK_SIGNING_KEY: Buffer.from(privateKey).toString("base64") },
      encoding: "utf8",
    },
  );
  assert.equal(signed.status, 0, signed.stderr);

  const { options } = await fixture(t);
  const root = merge(
    lib.apk.install([busybox(), apkTools()]),
    tree({ "/repository": host(pathToFileURL(join(directory, "apk"))) }),
  );
  const guest = await boot(t, root, options);
  const names = packages.map(({ name }) => name);
  const add = `apk --repository /repository/wasm32/Packages.adb add ${names.join(" ")}`;
  await assert.rejects(guest.sh(add), /UNTRUSTED/);
  await guest.fs.mkdir("/etc/apk/keys", { recursive: true });
  await guest.fs.writeTextFile("/etc/apk/keys/test.rsa.pub", publicKey);
  await guest.sh(add);

  const installed = await guest.sh("apk query --installed --fields name '*'");
  assert.deepEqual(installed.match(/(?<=Name: ).+/g)?.sort(), names.sort());
  // Three packages have a kill, and util-linux's is the one to use.
  assert.match(await guest.sh("apk info --who-owns /usr/bin/kill"), /owned by util-linux-/);
  assert.match(await guest.sh("/usr/bin/kill --version"), /util-linux/);
});
