import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";
import type { Artifact } from "lowland/build";
import { read_artifact } from "lowland/test";

const run = fileURLToPath(new URL("../src/run.ts", import.meta.url));

/** Runs the runner CLI from source, the way `node src/run.ts` does. */
export function spawn_runner(args: readonly string[]) {
  return spawn(process.execPath, [run, ...args], { stdio: "pipe" });
}

/** Writes a disk to a file that the guest may change, and that goes when the tests end. */
export async function disk_file(disk: Artifact) {
  const directory = await mkdtemp(join(tmpdir(), "linux-runner-"));
  after(() => rm(directory, { recursive: true }));
  const path = join(directory, "disk.img");
  await writeFile(path, await read_artifact(disk));
  return path;
}
