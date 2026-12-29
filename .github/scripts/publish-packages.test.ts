// SPDX-License-Identifier: MIT
// Runs the publisher against a directory. It needs rclone.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("publishing keeps earlier packages, never replaces one, and moves the index last", (t) => {
  const work = mkdtempSync(join(tmpdir(), "publish-packages-"));
  t.after(() => rmSync(work, { recursive: true }));
  const local = join(work, "repository/wasm32");
  const remote = join(work, "bucket/wasm32");
  mkdirSync(local, { recursive: true });
  const publish = () =>
    spawnSync(
      join(import.meta.dirname, "publish-packages.sh"),
      [join(work, "repository"), join(work, "bucket")],
      { encoding: "utf8", env: { ...process.env, RCLONE_CONFIG: "/dev/null" } },
    );
  const succeed = () => {
    const { status, stderr } = publish();
    assert.equal(status, 0, stderr);
  };

  writeFileSync(join(local, "app-1-r0.1111111111111111.apk"), "app 1");
  writeFileSync(join(local, "Packages.adb"), "index 1");
  succeed();
  assert.equal(readFileSync(join(remote, "Packages.adb"), "utf8"), "index 1");

  rmSync(join(local, "app-1-r0.1111111111111111.apk"));
  writeFileSync(join(local, "app-2-r0.2222222222222222.apk"), "app 2");
  writeFileSync(join(local, "Packages.adb"), "index 2");
  succeed();
  assert.equal(readFileSync(join(remote, "app-1-r0.1111111111111111.apk"), "utf8"), "app 1");
  assert.equal(readFileSync(join(remote, "app-2-r0.2222222222222222.apk"), "utf8"), "app 2");
  assert.equal(readFileSync(join(remote, "Packages.adb"), "utf8"), "index 2");

  // The same size, so that only its contents differ.
  writeFileSync(join(local, "app-2-r0.2222222222222222.apk"), "other");
  writeFileSync(join(local, "Packages.adb"), "index 3");
  assert.notEqual(publish().status, 0);
  assert.equal(readFileSync(join(remote, "app-2-r0.2222222222222222.apk"), "utf8"), "app 2");
  assert.equal(readFileSync(join(remote, "Packages.adb"), "utf8"), "index 2");
});
