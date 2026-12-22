// SPDX-License-Identifier: MIT

import type { Guest } from "./agent.ts";

/** Internal recipe for controlled staging paths. Layers arrive bottom first. */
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
    data: `lowerdir=${lowers.toReversed().join(":")},upperdir=${scratch}/upper,workdir=${scratch}/work`,
  });
}
