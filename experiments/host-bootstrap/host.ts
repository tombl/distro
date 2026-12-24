// SPDX-License-Identifier: MIT

import { spawn } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Built, Step, StepContext } from "../../packages/lowland/src/build/build.ts";
import { CommandFailure, files } from "../../packages/lowland/src/build/index.ts";
import {
  type PackDirectory,
  type PackNode,
  packTree,
} from "../../packages/lowland/src/erofs/index.ts";
import { requires } from "./graph.ts";

async function unpack(root: string, step: Step, { store, trees, signal }: StepContext) {
  const read = files(store, step.root.packs, signal);
  async function visit(path: string, hash: string, mode: number) {
    await fs.mkdir(path);
    for (const entry of await trees.read(hash, signal)) {
      signal.throwIfAborted();
      const child = join(path, entry.name);
      if (
        path === root &&
        (entry.name === "out" ||
          (["proc", "dev", "tmp", "run"].includes(entry.name) && entry.kind !== "dir"))
      )
        throw new Error("invalid sandbox root entry: " + entry.name);
      if (entry.kind === "dir") await visit(child, entry.hash, entry.mode);
      else if (entry.kind === "symlink") {
        await fs.symlink(entry.target, child);
        await fs.lutimes(child, 0, 0);
      } else {
        const blob = await read(entry.hash, entry.size);
        await fs.writeFile(child, blob.stream(), { flag: "wx", signal });
        await fs.chmod(child, entry.mode);
        await fs.utimes(child, 0, 0);
      }
    }
    await fs.chmod(path, mode);
    await fs.utimes(path, 0, 0);
  }
  await visit(root, step.root.hash, 0o755);
}

// /out must be new, so it lives entirely in upper. Walk only after bwrap
// and its PID namespace are gone. Never dereference a produced link.
async function capture(path: string, context: StepContext): Promise<Built> {
  let bytes = 512 * 1024 ** 2;
  let count = 100_000;
  async function visit(
    path: string,
  ): Promise<
    PackDirectory | { type: "symlink"; target: string } | { type: "file"; data: Blob; mode: number }
  > {
    context.signal.throwIfAborted();
    if (--count < 0) throw new Error("too many output entries");
    const stat = await fs.lstat(path);
    const mode = stat.mode & 0o7777;
    if (stat.isSymbolicLink()) return { type: "symlink", target: await fs.readlink(path) };
    if (stat.isDirectory()) {
      const entries = new Map<string, PackNode>();
      for (const name of await fs.readdir(path)) entries.set(name, await visit(join(path, name)));
      return { type: "directory", entries, mode };
    }
    if (!stat.isFile()) throw new Error("unsupported output: " + path);
    if ((bytes -= stat.size) < 0) throw new Error("output size limit exceeded");
    return { type: "file", mode, data: new Blob([await fs.readFile(path)]) };
  }
  const out = await visit(path);
  if (out.type === "directory") return context.ingest(packTree(out));
  if (out.type === "symlink") return { kind: "symlink", target: out.target, packs: [] };
  const hash = await context.store.put(out.data);
  return { kind: "file", hash, mode: out.mode, size: out.data.size, packs: [] };
}

// Only for trusted bootstrap recipes. No host paths from the recipe are bound.
export const hostExecutor = {
  tags: requires,
  async run(step: Step, context: StepContext) {
    if (process.platform !== "linux" || process.arch !== "x64")
      throw new Error("need x86_64 Linux");
    if (context.shell || step.caches.length) throw new Error("host shell and caches unsupported");
    const dir = await fs.mkdtemp(join(tmpdir(), "lowland-"));
    const lower = join(dir, "lower"),
      upper = join(dir, "upper"),
      work = join(dir, "work");
    const { signal } = context;
    try {
      await unpack(lower, step, context);
      await fs.mkdir(upper);
      await fs.mkdir(work);
      signal.throwIfAborted();
      // Keep the upper on disk so /out survives namespace teardown.
      // prettier-ignore
      const child = spawn("bwrap", [
        "--unshare-all", "--unshare-user", "--disable-userns", "--uid", "0", "--gid", "0",
        "--new-session", "--die-with-parent", "--hostname", "lowland",
        "--overlay-src", lower, "--overlay", upper, work, "/",
        "--dev", "/dev", "--proc", "/proc", "--perms", "1777", "--tmpfs", "/tmp", "--tmpfs", "/run",
        "--clearenv", ...step.env.flatMap(([k, v]) => ["--setenv", k, v]),
        "--chdir", step.cwd, "--", ...step.argv,
      ], { stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env.PATH } });
      const stop = () => child.kill("SIGKILL");
      signal.addEventListener("abort", stop, { once: true });
      let tail = "";
      const log = (chunk: Buffer) => {
        tail = (tail + chunk.toString()).slice(-4096);
        context.log(chunk);
      };
      child.stdout.on("data", log);
      child.stderr.on("data", log);
      const [code, why] = await once(child, "close").finally(() =>
        signal.removeEventListener("abort", stop),
      );
      signal.throwIfAborted();
      if (code !== 0)
        throw new CommandFailure(step, why ? "signal " + why : "exit code " + code, tail);
      return await capture(join(upper, "out"), context);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  },
};
