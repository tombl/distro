import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileSystemDevice } from "../../src/devices/index.ts";
import type { FileSystem } from "../../src/guest/index.ts";
import { NodeFS } from "../../src/node/index.ts";
import { guest_test } from "./fixture.ts";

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

  // execve opens the script with __FMODE_EXEC through virtio-fs.
  const script = "#!/bin/sh\necho running-in-guest\n";
  await writeFile(path.join(shared, "run"), script, { mode: 0o755 });
  await writeFile(path.join(shared, "data"), script, { mode: 0o644 });
  const result = await guest.run(["/tmp/shared/run"]);
  assert.equal(result.status.success, true);
  assert.equal(new TextDecoder().decode(result.stdout), "running-in-guest\n");
  await assert.rejects(guest.run(["/tmp/shared/data"]), { code: "EACCES" });

  await guest.fs.rename("/tmp/shared/from-guest", "/tmp/shared/renamed");
  assert.equal(await readFile(path.join(shared, "renamed"), "utf8"), "guest data");

  await guest.unmount("/tmp/shared");
});

guest_test("machines sharing a directory see each other's changes at once", async (t, fixture) => {
  const shared = await mkdtemp(path.join(tmpdir(), "linux-guest-node-shared-"));
  t.after(() => rm(shared, { recursive: true, force: true }));
  let flushes = 0;
  const [one, two] = await Promise.all(
    [0, 1].map(async () => {
      // Each machine opens the directory itself, as build machines do.
      const filesystem = new NodeFS(shared);
      const flush = filesystem.flush;
      filesystem.flush = (...args) => (flushes++, flush.apply(filesystem, args));
      const guest = await fixture.spawn([
        fileSystemDevice(filesystem, { tag: "shared", cache: false }),
      ]);
      await guest.fs.mkdir("/tmp/shared");
      await guest.mount("shared", "/tmp/shared", { type: "virtiofs" });
      return guest.fs;
    }),
  );
  assert(one && two);

  await one.mkdir("/tmp/shared/directory");
  const file = "/tmp/shared/directory/file";
  for (let i = 0; i < 20; i++) {
    const writer: FileSystem = i % 2 ? one : two;
    const reader: FileSystem = i % 2 ? two : one;
    // The reader has just learned that the name is missing.
    await assert.rejects(reader.stat(file), { code: "ENOENT" });
    await writer.writeTextFile(`${file}.tmp`, `first ${i}`);
    await writer.rename(`${file}.tmp`, file);
    assert.equal(await reader.readTextFile(file), `first ${i}`);
    // Replace it while the reader has the old one open.
    const old = await reader.open(file);
    await writer.writeTextFile(`${file}.tmp`, `the second ${i}`);
    await writer.rename(`${file}.tmp`, file);
    assert.equal(await reader.readTextFile(file), `the second ${i}`);
    await old.close();
    // Change it in place.
    await writer.truncate(file, 3);
    assert.equal((await reader.stat(file)).size, 3);
    assert.equal(await reader.readTextFile(file), "the");
    await reader.remove(file);
    await assert.rejects(writer.stat(file), { code: "ENOENT" });
  }
  // Closing a file here has nothing to flush, so each guest asks only once.
  assert.equal(flushes, 2);
});
