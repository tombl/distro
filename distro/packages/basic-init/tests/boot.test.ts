// The early boot oracle: the kernel boots the generic initramfs, which hands
// the disk's /init (boot.c) PID 1, with no guest agent involved. A broken
// agent therefore cannot hide whether the kernel and libc reach userspace.

import assert from "node:assert/strict";
import { test } from "node:test";
import { parseResult } from "../../../vm-test/protocol.ts";
import { bootRaw, suiteAsset } from "../../../vm-test/driver.ts";

const initramfs = await suiteAsset("basic-init", "boot.cpio");
const disk = await suiteAsset("basic-init", "basic-init-boot.erofs");

test("a raw boot reaches PID 1 on Linux", { timeout: 300_000 }, async (t) => {
  await using raw = await bootRaw({ initramfs, disks: [disk], signal: t.signal });
  const lines = await raw.until((line) => line === "::boot::done");

  const reports = new Map<string, string>();
  for (const line of lines) {
    const match = /^::boot::(\S+) ?(.*)$/.exec(line);
    if (match) reports.set(match[1]!, match[2]!);
  }
  assert.equal(reports.get("pid"), "1", "the disk's /init is not PID 1");
  assert.equal(reports.get("uname"), "Linux wasm");
});

for (const cpus of [1, 2]) {
  test(
    `a parked worker sees new pages after handoff (${cpus} vCPU${cpus === 1 ? "" : "s"})`,
    { timeout: 300_000 },
    async (t) => {
      const handoff = await suiteAsset("basic-init", "scheduler-handoff.erofs");
      await using raw = await bootRaw({ initramfs, disks: [handoff], cpus, signal: t.signal });
      const lines = await raw.until((line) => parseResult(line) !== undefined);
      assert.deepEqual(parseResult(lines.at(-1)!), { passed: true }, lines.join("\n"));
    },
  );
}
