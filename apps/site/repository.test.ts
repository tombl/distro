// SPDX-License-Identifier: MIT
// Installs from the repository as low.land serves it. Build the site first.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { file, merge, select, tree } from "lowland/build";
import { apkTools, busybox, lib } from "lowland/pkgs";
import { boot, fixture, read_artifact } from "lowland/test";
import repository, { published } from "./repository.ts";

test("every package can be installed beside the others, from a signed repository", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "apk-repository-"));
  t.after(() => rm(directory, { recursive: true }));
  const unsigned = repository();
  const index = join(directory, "Packages.adb");
  await writeFile(index, await read_artifact(select(unsigned, "/wasm32/Packages.adb")));
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const signed = spawnSync(process.execPath, [join(import.meta.dirname, "sign.ts"), index], {
    env: { ...process.env, APK_SIGNING_KEY: Buffer.from(privateKey).toString("base64") },
    encoding: "utf8",
  });
  assert.equal(signed.status, 0, signed.stderr);

  const { options } = await fixture(t);
  const root = merge(
    lib.apk.install([busybox(), apkTools()]),
    tree({ "/repository": unsigned }),
    tree({ "/repository/wasm32/Packages.adb": file(await readFile(index)) }),
  );
  const guest = await boot(t, root, options);
  const names = published().map(({ name }) => name);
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
