import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileSystemDevice } from "../machine/index.ts";
import { NodeFS } from "./fs.ts";
import { guest_test } from "../../test/guest.ts";

guest_test("node virtio-fs adapter mounts in a guest", async (t, fixture) => {
  const shared = await mkdtemp(path.join(tmpdir(), "linux-guest-node-mount-"));
  t.after(() => rm(shared, { recursive: true, force: true }));
  const filesystem = new NodeFS(shared);
  const guest = await fixture.spawn([
    fileSystemDevice(filesystem, { tag: "node-test", cache: false }),
  ]);
  await guest.fs.mkdir("/tmp/shared", { recursive: true });
  await guest.mount("node-test", "/tmp/shared", { type: "virtiofs" });

  await guest.fs.writeTextFile("/tmp/shared/from-guest", "guest data");
  assert.equal(await readFile(path.join(shared, "from-guest"), "utf8"), "guest data");

  await writeFile(path.join(shared, "from-host"), "host data");
  assert.equal(await guest.fs.readTextFile("/tmp/shared/from-host"), "host data");

  await guest.fs.rename("/tmp/shared/from-guest", "/tmp/shared/renamed");
  assert.equal(await readFile(path.join(shared, "renamed"), "utf8"), "guest data");

  await guest.fs.copyFile("/bin/busybox", "/tmp/shared/busybox");
  await guest.fs.chmod("/tmp/shared/busybox", 0o755);
  const { stdout } = await guest.run(["/tmp/shared/busybox", "echo", "started"]);
  assert.equal(new TextDecoder().decode(stdout), "started\n");

  await guest.unmount("/tmp/shared");
});
