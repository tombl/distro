// SPDX-License-Identifier: MIT

import type { Guest } from "../guest/index.ts";

/**
 * Mounts a writable overlay whose changes live in a tmpfs at `scratch`.
 * `lowers` are topmost first, as in `lowerdir`, and must need no escaping.
 */
export async function mount_overlay(
  guest: Guest,
  target: string,
  lowers: readonly string[],
  scratch: string,
) {
  await guest.fs.mkdir(scratch, { recursive: true });
  await guest.mount("tmpfs", scratch, { type: "tmpfs" });
  await guest.fs.mkdir(`${scratch}/upper`);
  await guest.fs.mkdir(`${scratch}/work`);
  await guest.fs.mkdir(target, { recursive: true });
  await guest.mount("overlay", target, {
    type: "overlay",
    data: `lowerdir=${lowers.join(":")},upperdir=${scratch}/upper,workdir=${scratch}/work`,
  });
}
