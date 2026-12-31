// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { SystemError } from "../../src/guest/index.ts";
import { diskScratch, diskStore } from "../../src/node/index.ts";
import { boot } from "../pkgs/guest.ts";
import { native } from "./native.ts";
import { type Box, type Program, type Status, suite } from "./programs.ts";
import { system } from "./suites.ts";

const ENVIRONMENT = {
  PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
  HOME: "/tmp",
  LC_ALL: "C",
  TZ: "UTC0",
  USER: "tester",
  LOGNAME: "tester",
  SHELL: "/bin/sh",
};

async function guest_box(t: TestContext, program: Program, cpus: number): Promise<Box> {
  const guest = await boot(
    t,
    system(program),
    {
      store: diskStore(),
      scratch: diskScratch(),
      signal: t.signal,
      onProgress(event) {
        if (event.type === "start") console.error("building", event.label);
      },
    },
    { cpus },
  );
  await guest.text(["hostname", "lowland"]);
  await guest.text(["find", "/out", "-type", "d", "-exec", "chown", "1000:100", "{}", "+"]);
  const decoder = new TextDecoder();
  return {
    async run(argv, options = {}) {
      const { status, stdout, stderr } = await guest.run(
        ["chroot", "--skip-chdir", "--userspec=1000:100", "--groups=100", "/", ...argv],
        {
          cwd: options.cwd ?? "/out",
          env: options.env,
          signal: AbortSignal.timeout(1000 * (options.patience ?? 120)),
        },
      );
      return {
        code: status.signal === "SIGKILL" ? 137 : status.signal ? 128 : status.code,
        stdout: decoder.decode(stdout),
        stderr: decoder.decode(stderr),
      };
    },
    async read(path) {
      try {
        return decoder.decode(await guest.fs.readFile(path));
      } catch (error) {
        if (error instanceof SystemError && error.code === "ENOENT") return undefined;
        throw error;
      }
    },
  };
}

export type Results = Map<string, { status: Status; log: string }>;

/** The same descriptors on both sides. xargs seeks back over unused input, so
 * it needs the file itself. Git's TAP and diagnostics must stay interleaved. */
function commands(box: Box, dir: string): Box {
  return {
    read: box.read,
    run(argv, options = {}) {
      const { stdin, limit, split, env, cwd, patience } = options;
      const redirect = split ? "" : " 2>&1";
      const command = limit ? ["timeout", "-s", "KILL", String(limit), ...argv] : argv;
      return box.run(
        [
          "sh",
          "-c",
          'input=$1; shift; exec "$@" <"$input"' + redirect,
          "sh",
          stdin ?? "/dev/null",
          ...command,
        ],
        {
          cwd,
          env: { ...ENVIRONMENT, HOME: dir, TMPDIR: dir, ...env },
          patience: patience ?? (limit ?? 60) + 60,
        },
      );
    },
  };
}

export async function run_suite(
  t: TestContext,
  program: Program,
  side: "native" | "guest",
  select: (parts: string[]) => string[],
) {
  const start = performance.now();
  const jobs = Number(process.env.JOBS ?? 2);
  assert.ok(Number.isInteger(jobs) && jobs > 0 && jobs <= 4);
  const box =
    side === "native" ? await native(t, program, jobs) : await guest_box(t, program, jobs);
  const ready = performance.now();
  const { parts, run, batch = 1 } = suite(program);
  const tools = commands(box, "/tmp");
  const list = select(await parts(tools));
  assert.ok(list.length, `no tests selected for ${program}`);
  const results: Results = new Map();
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const at = next;
      next += batch;
      const scratch = `/tmp/test-${at}`;
      const made = await tools.run(["mkdir", scratch]);
      assert.equal(made.code, 0, made.stdout);
      await run({
        box: commands(box, scratch),
        parts: list.slice(at, at + batch),
        scratch,
        limit: Number(process.env.LIMIT ?? (side === "guest" ? 900 : 90)),
        report(test, status, log = "") {
          results.set(test, { status, log: status === "PASS" ? "" : log.slice(-4096) });
        },
      });
      await tools.run(["chmod", "-R", "u+rwx", scratch]);
      const removed = await tools.run(["rm", "-rf", scratch]);
      assert.equal(removed.code, 0, removed.stdout);
    }
  };
  await Promise.all(Array.from({ length: jobs }, worker));
  const counts: Record<string, number> = {};
  for (const { status } of results.values()) counts[status] = (counts[status] ?? 0) + 1;
  const seconds = (ms: number) => (ms / 1000).toFixed(1);
  t.diagnostic(
    `${side} ${program}: ${JSON.stringify(counts)}, built in ${seconds(ready - start)} s, ran in ${seconds(performance.now() - ready)} s`,
  );
  return results;
}
