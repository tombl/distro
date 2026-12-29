// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { run, start } from "./helpers.ts";

test("util-linux makes images", async (t) => {
  const guest = await start(t);

  // The kernel can't swap, but an image can be for another.
  await t.test("for swapping", async () => {
    await guest.fs.writeFile("/tmp/swap", new Uint8Array(1 << 20));
    assert.equal((await run(guest, ["mkswap", "-L", "SWAP", "swap"])).status, 0);
    assert.match(await guest.text(["file", "swap"]), /Linux swap file/);
  });

  await t.test("of minix", async () => {
    await guest.fs.writeFile("/tmp/minix", new Uint8Array(256 << 10));
    await guest.text(["mkfs.minix", "minix"]);
    const type = ["blkid", "-p", "-s", "TYPE", "-o", "value", "minix"];
    assert.equal(await guest.text(type), "minix\n");
    assert.match(await guest.text(["wipefs", "minix"]), /minix/);
  });

  await t.test("of cramfs", async (t) => {
    const files = {
      regular: "regular file\n",
      duplicate: "regular file\n",
      // Longer than a block.
      long: "ABCDEFGHIJKLMNOPQRSTUVWXYZ".repeat(2700),
    };
    await guest.fs.mkdir("/tmp/source");
    for (const [name, text] of Object.entries(files))
      await guest.fs.writeTextFile(`/tmp/source/${name}`, text);
    await guest.fs.symlink("regular", "/tmp/source/link");

    await t.test("fsck.cramfs checks and extracts them", async () => {
      await guest.text(["mkfs.cramfs", "source", "cramfs"]);
      assert.match(await guest.text(["fsck.cramfs", "-v", "cramfs"]), /cramfs: OK/);
      await guest.text(["fsck.cramfs", "--extract=/tmp/extracted", "cramfs"]);
      for (const [name, text] of Object.entries(files))
        assert.equal(await guest.fs.readTextFile(`/tmp/extracted/${name}`), text, name);
      assert.equal(await guest.fs.readLink("/tmp/extracted/link"), "regular");
    });

    // fsck.cramfs can't read these.
    await t.test("they can start with another image", async () => {
      const embed = (name: string) =>
        run(guest, ["mkfs.cramfs", "-i", name, "source", `cramfs-${name}`]);
      const image = "boot image\n";
      await guest.fs.writeTextFile("/tmp/boot", image);
      assert.equal((await embed("boot")).status, 0);
      const made = await guest.fs.readFile("/tmp/cramfs-boot");
      // It follows a header of 76 bytes.
      const embedded = made.subarray(76, 76 + image.length);
      assert.equal(new TextDecoder().decode(embedded), image);

      await guest.fs.writeTextFile("/tmp/empty", "");
      assert.notEqual((await embed("empty")).status, 0);
      await guest.fs.writeTextFile("/tmp/huge", "");
      await guest.fs.truncate("/tmp/huge", 2147483645);
      assert.notEqual((await embed("huge")).status, 0);
    });
  });
});

test("fsck runs a checker for each filesystem", async (t) => {
  const guest = await start(t);
  await guest.sh("touch one two");

  const env = { PATH: "/tmp:/bin:/usr/bin:/sbin:/usr/sbin", FSCK_FORCE_ALL_PARALLEL: "1" };
  /** Makes the checker, which is given the name of a filesystem. */
  const checker = (body: string, type = "test") =>
    guest.fs.writeTextFile(
      `/tmp/fsck.${type}`,
      `#!/bin/sh\nfor name; do :; done\nname=\${name##*/}\n${body}\n`,
      { mode: 0o755 },
    );
  const fsck = (args: string[], input?: string) =>
    run(guest, ["fsck", "-T", "-t", "test", ...args], { env, input });

  await t.test("it returns the checker's status, and what it used", async () => {
    await checker("exit 4");
    assert.equal((await fsck(["/tmp/one"])).status, 4);
    assert.match((await fsck(["-r", "/tmp/one"])).out, /\/tmp\/one: status 4, rss /);
  });

  await t.test("checkers run at the same time", { timeout: 10_000 }, async () => {
    await checker(
      "touch $name-started; until [ -e one-started ] && [ -e two-started ]; do sleep .05; done",
    );
    assert.equal((await fsck(["/tmp/one", "/tmp/two"])).status, 0);
  });

  await t.test("or one after the other, with -s", async () => {
    await checker("echo start; sleep .2; echo end");
    assert.deepEqual(await fsck(["-s", "/tmp/one", "/tmp/two"]), {
      out: "start\nend\nstart\nend\n",
      err: "",
      status: 0,
    });
  });

  await t.test("only a checker on its own gets the input", async () => {
    await checker('read -r line; echo "read:$line"');
    const both = await fsck(["/tmp/one", "/tmp/two"], "text\n");
    assert.deepEqual(both, { out: "read:\nread:\n", err: "", status: 0 });
    const single = await fsck(["/tmp/one"], "text\n");
    assert.deepEqual(single, { out: "read:text\n", err: "", status: 0 });
  });

  await t.test("it passes on SIGTERM", { timeout: 10_000 }, async () => {
    await checker("trap 'echo TERM; exit 0' TERM; echo ready; while :; do sleep .1; done");
    const child = await guest.spawn(["fsck", "-T", "-t", "test", "/tmp/one"], { cwd: "/tmp", env });
    const screen = new Screen(child);
    await screen.expect(/ready/);
    await child.kill();
    await screen.expect(/TERM/);
    assert.equal((await child.status).code, 0);
  });

  // Only one shows its progress at a time. SIGUSR1 tells the next to start.
  await t.test(
    "the next checker shows its progress when one ends",
    { timeout: 10_000 },
    async () => {
      await checker(
        `if [ "$name" = one ]; then
        until [ -e waiting ]; do sleep .05; done
        exit 0
      fi
      trap 'echo USR1; exit 0' USR1
      touch waiting
      for i in $(seq 100); do sleep .1; done
      exit 8`,
        "ext4",
      );
      const argv = ["fsck", "-T", "-C0", "-t", "ext4", "/tmp/one", "/tmp/two"];
      const { out, status } = await run(guest, argv, { env });
      assert.equal(status, 0);
      assert.equal(out, "USR1\n");
    },
  );
});
