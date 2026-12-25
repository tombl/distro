import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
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

// The kernel asks for a lease back with SIGIO, which ends this program and so its lease.
const lease = `
import fcntl, signal, sys
file = open(sys.argv[1], "r+")
fcntl.fcntl(file, fcntl.F_SETLEASE, fcntl.F_WRLCK)
print("held", flush=True)
signal.pause()
`;

guest_test("a shared file opens while another program holds a lease on it", async (t, fixture) => {
  if (process.platform !== "linux") return t.skip("only Linux has file leases");
  const shared = await mkdtemp(path.join(tmpdir(), "linux-guest-node-lease-"));
  t.after(() => rm(shared, { recursive: true, force: true }));
  const file = path.join(shared, "file");
  await writeFile(file, "contents");
  const guest = await fixture.spawn([fileSystemDevice(new NodeFS(shared), { tag: "node-test" })]);
  await guest.mount("node-test", "/mnt", { type: "virtiofs" });

  const holder = spawn("python3", ["-c", lease, file], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => holder.kill());
  const exit = once(holder, "exit");
  await once(holder.stdout, "data");

  // truncate opens its file with O_NONBLOCK.
  const { status, stderr } = await guest.run(["truncate", "-s", "4", "/mnt/file"]);
  assert.ok(status.success, new TextDecoder().decode(stderr));
  assert.equal(await readFile(file, "utf8"), "cont");
  assert.deepEqual(await exit, [null, "SIGIO"]);
});
