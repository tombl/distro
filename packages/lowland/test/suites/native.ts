// SPDX-License-Identifier: MIT

// The same release without the port's patches, compiled and run on Linux with
// musl. Bubblewrap gives it the same paths, user and hostname as the guest.

import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { fetch } from "../../src/build/index.ts";
import { settings } from "../../src/pkgs/busybox/recipe.ts";
import { read_artifact } from "../artifact.ts";
import lock from "./alpine.json" with { type: "json" };
import { type Box, build_command, type Program, type Ran } from "./programs.ts";
import { release } from "./suites.ts";

const cache = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "lowland/suites");
const key = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const etc = fileURLToPath(new URL("etc/", import.meta.url));

/** Publish complete trees only. Another shard may have finished one meanwhile. */
async function cached(id: string, create: (dir: string) => Promise<void>) {
  const path = join(cache, id);
  if (existsSync(path)) return path;
  mkdirSync(cache, { recursive: true });
  const dir = mkdtempSync(path + "-");
  try {
    await create(dir);
    if (!existsSync(path)) renameSync(dir, path);
    return path;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function alpine() {
  return cached(key(lock), async (dir) => {
    const files = join(dir, "packages");
    mkdirSync(files);
    mkdirSync(join(dir, "out"));
    const packages = [];
    for (const [path, integrity] of Object.entries(lock)) {
      const data = await read_artifact(
        fetch(`https://dl-cdn.alpinelinux.org/alpine/v3.23/${path}`, integrity),
      );
      if (path.endsWith(".apk")) {
        const name = path.split("/").at(-1)!;
        writeFileSync(join(files, name), data);
        packages.push("/packages/" + name);
      } else execFileSync("tar", ["-xz", "-C", dir], { input: data });
    }
    execFileSync("bwrap", [
      "--unshare-all",
      "--uid",
      "0",
      "--gid",
      "0",
      "--bind",
      dir,
      "/",
      "--dev",
      "/dev",
      "--proc",
      "/proc",
      "/sbin/apk",
      "add",
      "--no-chown",
      "--repositories-file",
      "/dev/null",
      "--no-network",
      ...packages,
    ]);
    rmSync(files, { recursive: true });
  });
}

export async function native(t: TestContext, program: Program, jobs: number): Promise<Box> {
  // BusyBox du measures allocated blocks. A compressed host filesystem
  // changes its answer for a file of zeroes. Use tmpfs as in the guest.
  const tmp = mkdtempSync(join(process.env.SUITES_TMPDIR ?? "/dev/shm", "lowland-suite-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const root = await alpine();
  const scratch = mkdtempSync(join(tmp, "tmp-"));
  const { archive, fixes, pin } = release(program);
  const command = build_command(program, false);
  function run(
    out: string[],
    argv: string[],
    cwd: string,
    env: Record<string, string>,
    seconds: number,
  ) {
    const args = [
      "--unshare-all",
      "--die-with-parent",
      "--new-session",
      "--uid",
      "1000",
      "--gid",
      "100",
      "--hostname",
      "lowland",
      "--clearenv",
      ...Object.entries(env).flatMap(([name, value]) => ["--setenv", name, value]),
      "--ro-bind",
      root,
      "/",
      "--ro-bind",
      etc,
      "/etc",
      "--proc",
      "/proc",
      "--dev",
      "/dev",
      "--bind",
      scratch,
      "/tmp",
      ...out,
      "--chdir",
      cwd,
      ...argv,
    ];
    return new Promise<Ran>((resolve, reject) => {
      execFile(
        "bwrap",
        args,
        { timeout: seconds * 1000, killSignal: "SIGKILL", maxBuffer: 64 * 1024 ** 2 },
        (error, stdout, stderr) => {
          if (error && typeof error.code !== "number" && !error.signal) return reject(error);
          resolve({ code: error?.signal ? 137 : Number(error?.code ?? 0), stdout, stderr });
        },
      );
    });
  }
  const src = await cached(
    key([lock, pin, command, program === "busybox" && settings]),
    async (dir) => {
      const path = join(tmp, "archive");
      writeFileSync(path, await read_artifact(archive));
      execFileSync("tar", ["-xf", path, "--strip-components=1", "-C", dir]);
      rmSync(path);
      for (const fix of fixes)
        execFileSync("patch", ["-p0", "-s"], { cwd: dir, input: await read_artifact(fix) });
      if (program === "busybox") writeFileSync(join(dir, "lowland.config"), settings);
      const result = await run(
        ["--bind", dir, "/out"],
        command,
        "/out",
        {
          PATH: "/usr/bin:/bin",
          HOME: "/tmp",
          CORES: String(jobs),
          LC_ALL: "C",
          CFLAGS: "-O2 -std=gnu17",
          LDFLAGS: "-static",
        },
        3600,
      );
      if (result.code)
        throw new Error(
          `${program} failed to build\n${result.stdout.slice(-1000)}\n${result.stderr.slice(-3000)}`,
        );
    },
  );
  const copy = join(tmp, "out");
  execFileSync("cp", ["-a", "--reflink=auto", src, copy]);
  const overlay = ["--bind", copy, "/out"];
  const box: Box = {
    run: (argv, opts = {}) =>
      run(overlay, argv, opts.cwd ?? "/out", opts.env ?? {}, opts.patience ?? 120),
    async read(path) {
      const result = await box.run(["cat", path], { env: { PATH: "/usr/bin:/bin" } });
      return result.code === 0 ? result.stdout : undefined;
    },
  };
  return box;
}
