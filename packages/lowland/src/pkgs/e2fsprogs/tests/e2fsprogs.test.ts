// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { blockDevice, type BlockStorage } from "../../../machine/index.ts";
import { busybox, e2fsprogs, lib } from "../../index.ts";

/** A disk that only holds the blocks written to it. */
function sparse_storage(capacity: number): BlockStorage {
  const blocks = new Map<number, Uint8Array>();
  const each = (offset: number, length: number, use: (at: number, sector: number) => void) => {
    for (let at = 0; at < length; at += 512) use(at, (offset + at) / 512);
  };
  return {
    capacity,
    read(offset, target) {
      each(offset, target.byteLength, (at, sector) => {
        const block = blocks.get(sector);
        if (block) target.set(block, at);
        else target.fill(0, at, at + 512);
      });
      return target.byteLength;
    },
    write(offset, data) {
      each(offset, data.byteLength, (at, sector) => {
        blocks.set(sector, data.slice(at, at + 512));
      });
      return data.byteLength;
    },
    flush() {},
  };
}

test("the kernel mounts and fills an ext4 filesystem bigger than 4 GiB", async (t) => {
  const { options } = await fixture(t);
  const devices = [blockDevice(sparse_storage(6 * 1024 ** 3))];
  const root = lib.install(busybox(), e2fsprogs());
  const guest = await boot(t, root, options, { devices });
  await guest.text(["mke2fs", "-q", "-t", "ext4", "-L", "data", "/dev/vdb"]);
  // The last block group starts past 4 GiB, where a truncated offset would
  // have overwritten the start of the disk.
  assert.equal(
    await guest.sh(`
      mkdir /mnt
      mount -t ext4 /dev/vdb /mnt
      echo hello > /mnt/file
      umount /mnt
      mount -t ext4 /dev/vdb /mnt
      cat /mnt/file
      awk '$2 == "/mnt" { print $3 }' /proc/mounts
      test "$(df -m /mnt | awk 'NR == 2 { print $2 }')" -gt 5000`),
    "hello\next4\n",
  );
});
