import assert from "node:assert/strict";
import { bootMachine } from "../../src/machine/index.ts";
import { vsockDevice } from "../../src/devices/index.ts";
import { test } from "node:test";
import { CLD, O } from "../../src/guest/abi.ts";
import { GuestSession } from "../../src/guest/conn.ts";
import {
  exitCode,
  type FsFile,
  type Guest,
  guestAgent,
  SeekMode,
  SystemError,
} from "../../src/guest/index.ts";
import { spawn_stdio, spawn_terminal } from "../../src/guest/process.ts";
import {
  type FileAction,
  type GuestFd,
  getpid,
  kill,
  mkdirat,
  mount,
  openat,
  read,
  spawn,
  SPAWN,
  write,
} from "../../src/guest/syscalls.ts";
import { agent_initramfs, busybox_initramfs, exec_creds, secureexec } from "./assets.ts";
import { guest_test } from "./fixture.ts";
import { collect, console_output, pattern_bytes } from "./helpers.ts";
import { mountRoot, rootDevice } from "./system.ts";

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const succeeded = { success: true, code: 0, signal: null };

// Fails rather than hangs if `promise` does not settle in time.
async function within<T>(ms: number, promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`still pending after ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([promise, expired]);
  } finally {
    clearTimeout(timer);
  }
}

async function assert_missing_program(guest: Pick<Guest, "spawn" | "run">) {
  const missing = (error: unknown) => error instanceof SystemError && error.code === "ENOENT";
  await assert.rejects(guest.spawn(["no-such-program"]), missing);
  await assert.rejects(guest.run(["no-such-program"]), missing);
}

const encode = (text: string) => new TextEncoder().encode(text);

// The host's ends of pipes and terminals in the agent's descriptor table.
// Lane sockets come and go with traffic, so only these are counted.
async function host_ends(guest: Pick<Guest, "fs">) {
  const ends: string[] = [];
  for await (const entry of guest.fs.readDir("/proc/self/fd")) {
    const target = await guest.fs.readLink(`/proc/self/fd/${entry.name}`).catch(() => "");
    if (target.startsWith("pipe:") || target === "/dev/ptmx") ends.push(target);
  }
  return ends.length;
}

guest_test("processes", async (t, fixture) => {
  const guest = await fixture.spawn();
  const directory = "/tmp/processes";
  await guest.fs.mkdir(directory);
  try {
    const large = pattern_bytes(256 * 1024);
    await guest.fs.writeFile(`${directory}/large.bin`, large);
    await t.test("reports ENOEXEC for a Wasm module that is not a Linux program", async () => {
      const path = `${directory}/empty.wasm`;
      const empty = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
      assert.ok(WebAssembly.validate(empty));
      await guest.fs.writeFile(path, empty, { mode: 0o755 });
      await assert.rejects(
        guest.spawn([path]),
        (error: unknown) =>
          error instanceof SystemError && error.errno === 8 && error.code === "ENOEXEC",
      );
    });

    await t.test("streams stdio and configures the environment", async () => {
      const child = await guest.spawn(
        ["sh", "-c", 'cat; printf \'%s:%s\' "$GREETING" "$PWD" >&2'],
        {
          cwd: directory,
          env: { GREETING: "hello" },
        },
      );
      const output = collect(child.stdout);
      const error = collect(child.stderr);
      const status = child.status;
      const stdin = child.stdin.getWriter();
      await stdin.write(large);
      await stdin.close();
      const [stdout, stderr, result] = await Promise.all([output, error, status]);
      assert.deepEqual(stdout, large);
      assert.equal(new TextDecoder().decode(stderr), `hello:${directory}`);
      assert.deepEqual(result, { success: true, code: 0, signal: null });
    });

    await t.test("runs processes concurrently with filesystem traffic", async () => {
      const concurrent = await Promise.all([guest.spawn(["cat"]), guest.spawn(["cat"])]);
      const collected = concurrent.map((process) => ({
        output: collect(process.stdout),
        error: collect(process.stderr),
        status: process.status,
      }));
      assert.equal((await guest.fs.stat(`${directory}/large.bin`)).size, large.byteLength);
      await Promise.all(
        concurrent.map(async (process, index) => {
          const writer = process.stdin.getWriter();
          await writer.write(large.subarray(index * 32 * 1024, (index + 1) * 32 * 1024));
          await writer.close();
        }),
      );
      for (const [index, { output, error, status }] of collected.entries()) {
        assert.deepEqual(await output, large.subarray(index * 32 * 1024, (index + 1) * 32 * 1024));
        assert.equal((await error).byteLength, 0);
        assert.deepEqual(await status, { success: true, code: 0, signal: null });
      }
    });

    await t.test("kills processes with signals", async () => {
      const signalled = await guest.spawn(["sleep", "30"]);
      await signalled.kill("SIGTERM");
      const status = await signalled.status;
      assert.deepEqual(status, { success: false, code: null, signal: "SIGTERM" });
      assert.equal(exitCode(status), 143);
    });

    await t.test("runs in / unless told otherwise", async () => {
      const result = await guest.run(["pwd"]);
      assert.equal(new TextDecoder().decode(result.stdout), "/\n");
      assert.equal(exitCode(result.status), 0);
    });

    await t.test("feeds run() its input", async () => {
      const text = await guest.run(["sort"], { input: "b\na\n" });
      assert.equal(new TextDecoder().decode(text.stdout), "a\nb\n");
      const bytes = await guest.run(["wc", "-c"], { input: new Uint8Array(70_000) });
      assert.equal(new TextDecoder().decode(bytes.stdout).trim(), "70000");
      // A command that stops reading early is no failure of run().
      const head = await guest.run(["head", "-c", "1"], { input: new Uint8Array(1 << 20) });
      assert.equal(head.stdout.byteLength, 1);
      const failed = await guest.run(["sh", "-c", "exit 3"], { input: "ignored" });
      assert.deepEqual(failed.status, { success: false, code: 3, signal: null });
      assert.equal(exitCode(failed.status), 3);
      // An input stream that never ends doesn't hold up a command that
      // exits without reading it, and is cancelled.
      let cancelled = false;
      const open = new ReadableStream<Uint8Array>({
        cancel() {
          cancelled = true;
        },
      });
      const done = await guest.run(["true"], { input: open });
      assert.equal(done.status.success, true);
      assert.equal(cancelled, true);
      // An input that fails still ends stdin, so the command finishes, and
      // run() reports the input's error.
      const failure = new Error("the input failed");
      let pulls = 0;
      const failing = new ReadableStream<Uint8Array>({
        // The first chunk is delivered, and the stream fails on the next pull.
        pull(controller) {
          if (pulls++ === 0) controller.enqueue(new TextEncoder().encode("partial\n"));
          else controller.error(failure);
        },
      });
      await assert.rejects(guest.run(["cat"], { input: failing }), (error) => error === failure);
      // An input that can't be read fails run() before the command starts.
      const locked = new ReadableStream<Uint8Array>();
      locked.getReader();
      await assert.rejects(guest.run(["cat"], { input: locked }), TypeError);
      await assert.rejects(
        guest.run(["cat"], { input: "x", stdio: ["null", "pipe", "pipe"] }),
        TypeError,
      );
    });

    await t.test("gives an exec from a clone child the credentials execve() defines", async (t) => {
      // Each case clones a caller as root or uid 1000, which clones a child
      // that may become uid 1000 and then execs an image that checks its
      // real and effective ids.
      const image = `${directory}/exec-creds`;
      const setuid = `${directory}/exec-creds-setuid-root`;
      const setgid = `${directory}/exec-creds-setgid-user`;
      for (const [path, gid, mode] of [
        [image, 0, 0o755],
        [setuid, 0, 0o4755],
        [setgid, 1000, 0o2755],
      ] as const) {
        await guest.fs.writeFile(path, exec_creds);
        await guest.fs.chown(path, 0, gid);
        await guest.fs.chmod(path, mode);
      }
      const cases = [
        { name: "execs as root", caller: 0, child: "-", path: image, want: [0, 0, 0, 0] },
        {
          name: "becomes a user, then execs",
          caller: 0,
          child: "1000",
          path: image,
          want: [1000, 1000, 1000, 1000],
        },
        {
          name: "of root execs a setuid-root image",
          caller: 0,
          child: "-",
          path: setuid,
          want: [0, 0, 0, 0],
        },
        {
          name: "of a user execs a setuid-root image",
          caller: 1000,
          child: "-",
          path: setuid,
          want: [1000, 0, 1000, 1000],
        },
        {
          name: "of root execs a setgid image",
          caller: 0,
          child: "-",
          path: setgid,
          want: [0, 0, 0, 1000],
        },
      ];
      for (const kind of ["vfork", "fork"]) {
        for (const { name, caller, child, path, want } of cases) {
          await t.test(`${kind} child ${name}`, async () => {
            const result = await guest.run([
              image,
              "run",
              kind,
              String(caller),
              child,
              path,
              ...want.map(String),
            ]);
            assert.deepEqual(result.status, succeeded, decode(result.stderr));
          });
        }
      }
      // system() execs from a vfork child. Every exec clears keepcaps, and
      // root's capabilities depend on securebits and the user namespace.
      for (const steps of [
        [],
        ["user"],
        ["keepcaps"],
        ["keepcaps", "user", "one-cap"],
        ["keepcaps", "user", "no-caps"],
        ["noroot"],
        ["userns"],
        ["user", "userns"],
      ]) {
        await t.test(`system() after ${steps.join(", ") || "nothing"}`, async () => {
          const result = await guest.run([image, "system", ...steps]);
          assert.deepEqual(result.status, succeeded, decode(result.stderr));
        });
      }
    });

    await t.test("reports fatal process signals", async () => {
      const crashed = await guest.spawn(["sh", "-c", "kill -SEGV $$"]);
      assert.deepEqual(await crashed.status, {
        success: false,
        code: null,
        signal: 11,
      });
    });

    await t.test("reports AT_SECURE for a setuid exec by another user", async () => {
      // `secureexec drop <copy>` becomes uid 65534 and runs the copy, which
      // prints the AT_SECURE and AT_EUID the kernel gave it.
      const plain = `${directory}/secureexec`;
      const setuid = `${directory}/secureexec-setuid`;
      for (const [path, mode] of [
        [plain, 0o755],
        [setuid, 0o4755],
      ] as const) {
        await guest.fs.writeFile(path, secureexec);
        await guest.fs.chown(path, 0, 0);
        await guest.fs.chmod(path, mode);
      }
      const report = async (copy: string) => {
        const result = await guest.run([plain, "drop", copy]);
        assert.deepEqual(result.status, succeeded, decode(result.stderr));
        return decode(result.stdout);
      };
      assert.equal(await report(setuid), "1 0\n");
      assert.equal(await report(plain), "0 65534\n");
    });

    await t.test("isolates user module traps to the offending process", async () => {
      const survivor = await guest.spawn(["cat"]);
      const survivor_output = collect(survivor.stdout);
      const crashed = await guest.spawn(["/tmp/user-trap"]);
      assert.deepEqual(await crashed.status, {
        success: false,
        code: null,
        signal: 11,
      });

      const input = survivor.stdin.getWriter();
      await input.write(new TextEncoder().encode("still running\n"));
      await input.close();
      assert.equal(new TextDecoder().decode(await survivor_output), "still running\n");
      assert.deepEqual(await survivor.status, {
        success: true,
        code: 0,
        signal: null,
      });

      const after = await guest.spawn(["true"]);
      assert.deepEqual(await after.status, {
        success: true,
        code: 0,
        signal: null,
      });
    });

    await t.test("starts each process in memory that reads as zero", async () => {
      // A worker may give a process the memory of one that ended. Each run
      // checks that the memory it has not written reads as zero, then
      // dirties it: directly from the agent, and through a shell's forks.
      for (let i = 0; i < 6; i++) {
        const result = await guest.run(["/tmp/memory-zero"]);
        assert.deepEqual(result.status, succeeded, decode(result.stdout));
      }
      const forked = await guest.run([
        "sh",
        "-c",
        "for i in 1 2 3 4 5 6; do /tmp/memory-zero || exit; done",
      ]);
      assert.deepEqual(forked.status, succeeded, decode(forked.stdout));
    });

    await t.test("reports explicit exit statuses", async () => {
      const exited = await guest.spawn(["sh", "-c", "exit 37"]);
      assert.deepEqual(await exited.status, {
        success: false,
        code: 37,
        signal: null,
      });
    });

    await t.test("finds locally installed commands on the default PATH", async () => {
      for (const dir of ["bin", "sbin"]) {
        const bin = `/usr/local/${dir}`;
        const name = `local-${dir}`;
        await guest.fs.mkdir(bin, { recursive: true });
        await guest.fs.writeTextFile(`${bin}/${name}`, '#!/bin/sh\nprintf %s "$PATH"\n', {
          mode: 0o755,
        });
        const result = await guest.run([name]);
        assert.deepEqual(result.status, succeeded);
        assert.equal(
          decode(result.stdout),
          "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        );
      }
    });

    await t.test("resolves commands from the supplied PATH and cwd", async () => {
      const bin = `${directory}/custom-bin`;
      await guest.fs.mkdir(bin);
      const command = `${bin}/path-command`;
      await guest.fs.writeTextFile(command, '#!/bin/sh\nprintf \'%s:%s\' "$PATH" "$PWD"\n');
      await guest.fs.chmod(command, 0o755);

      const child = await guest.spawn(["path-command"], {
        cwd: directory,
        env: { PATH: "custom-bin" },
      });
      const output = collect(child.stdout);
      await child.stdin.getWriter().close();
      assert.deepEqual(await child.status, {
        success: true,
        code: 0,
        signal: null,
      });
      assert.equal(new TextDecoder().decode(await output), `custom-bin:${directory}`);
    });

    await t.test("rejects missing programs", () => assert_missing_program(guest));

    await t.test("aborts processes", async () => {
      const abort_controller = new AbortController();
      const aborted = await guest.spawn(["sleep", "30"], {
        signal: abort_controller.signal,
      });
      const abort_reason = new Error("cancel process");
      abort_controller.abort(abort_reason);
      await assert.rejects(aborted.status, (error) => error === abort_reason);
    });

    await t.test("rejects a spawn whose signal has already aborted", async () => {
      const log = `${directory}/aborted`;
      const reason = new Error("cancel before spawning");
      await assert.rejects(
        guest.spawn(["sh", "-c", `echo ran > ${log}`], { signal: AbortSignal.abort(reason) }),
        (error) => error === reason,
      );
      await assert.rejects(guest.fs.stat(log), { code: "ENOENT" });
    });

    await t.test("blocked processes share a readiness wait", async () => {
      // Every one waits on its stdin with reads pending on stdout and stderr
      // and its exit awaited: none of that may hold a lane per process, so
      // the process after them still starts and finishes.
      const count = 24;
      const blocked = await within(
        20_000,
        Promise.all(Array.from({ length: count }, () => guest.spawn(["cat"]))),
      );
      try {
        const outputs = blocked.map((child) => collect(child.stdout));
        const errors = blocked.map((child) => collect(child.stderr));
        const late = await within(10_000, guest.run(["echo", "still room"]));
        assert.deepEqual(late.status, succeeded);
        assert.equal(decode(late.stdout), "still room\n");
        assert.equal((await within(5000, guest.fs.stat(directory))).isDirectory, true);

        // Once the burst subsides, the session thread handles both the
        // listener and readiness. Only the lane reading /proc is needed.
        const deadline = Date.now() + 5000;
        let threads: number;
        do {
          const status = await guest.fs.readTextFile("/proc/self/status");
          threads = Number(/^Threads:\s+(\d+)$/m.exec(status)?.[1]);
          if (threads === 2) break;
          await new Promise((resolve) => setTimeout(resolve, 50));
        } while (Date.now() < deadline);
        assert.equal(threads, 2);

        // Feed them in reverse, so each finishes while the others still wait.
        for (const [index, child] of [...blocked.entries()].reverse()) {
          const writer = child.stdin.getWriter();
          await writer.write(encode(`process ${index}\n`));
          await writer.close();
          assert.deepEqual(await within(5000, child.status), succeeded);
        }
        for (const [index, output] of outputs.entries()) {
          assert.equal(decode(await output), `process ${index}\n`);
          assert.equal((await errors[index]!).byteLength, 0);
        }
      } finally {
        await Promise.all(blocked.map((child) => child[Symbol.asyncDispose]()));
      }
    });

    await t.test("reports every exit of many short processes", async () => {
      // Exits arrive faster than they are waited for, and in any order.
      const count = 128;
      const results = await within(
        60_000,
        Promise.all(
          Array.from({ length: count }, (_, index) =>
            guest.run(["sh", "-c", `exit ${index % 64}`]),
          ),
        ),
      );
      for (const [index, result] of results.entries()) {
        assert.deepEqual(result.status, {
          success: index % 64 === 0,
          code: index % 64,
          signal: null,
        });
      }
      const signalled = await Promise.all(
        Array.from({ length: 16 }, () => guest.spawn(["sh", "-c", "kill -TERM $$"])),
      );
      for (const child of signalled) {
        assert.deepEqual(await within(5000, child.status), {
          success: false,
          code: null,
          signal: "SIGTERM",
        });
      }
    });

    await t.test("waits for pipes to be ready in both directions", async () => {
      // Output that comes only after a pause, while a read waits for it.
      const slow = await guest.spawn(["sh", "-c", "sleep 0.3; echo late; sleep 0.3; echo later"]);
      assert.equal(decode(await within(5000, collect(slow.stdout))), "late\nlater\n");
      assert.deepEqual(await slow.status, succeeded);

      // Turn by turn: each reply is read before the next line is written.
      const echo = await guest.spawn(["sh", "-c", "while read line; do echo got $line; done"]);
      const reader = echo.stdout.getReader();
      const writer = echo.stdin.getWriter();
      for (let turn = 0; turn < 20; turn++) {
        await writer.write(encode(`${turn}\n`));
        let reply = "";
        while (!reply.endsWith("\n")) {
          const { value, done } = await within(5000, reader.read());
          assert.equal(done, false);
          reply += decode(value!);
        }
        assert.equal(reply, `got ${turn}\n`);
      }
      await writer.close();
      assert.equal((await reader.read()).done, true);
      assert.deepEqual(await echo.status, succeeded);

      // Far more than the pipe holds, both ways at once, so writes wait for
      // the guest to drain them and reads for it to refill.
      const bulk = pattern_bytes(4 * 1024 * 1024);
      const cat = await guest.spawn(["cat"]);
      const output = collect(cat.stdout);
      const input = cat.stdin.getWriter();
      for (let offset = 0; offset < bulk.byteLength; offset += 256 * 1024) {
        await input.write(bulk.subarray(offset, offset + 256 * 1024));
      }
      await input.close();
      assert.deepEqual(await within(60_000, output), bulk);
      assert.deepEqual(await cat.status, succeeded);
    });

    await t.test("closes a process with reads and writes waiting", async () => {
      const before = await host_ends(guest);
      // Its stdin is never read, so writes past the pipe and the host buffer
      // wait, and its output never comes, so reads wait too.
      const stuck = await guest.spawn(["sh", "-c", "sleep 30"]);
      const output = collect(stuck.stdout);
      const error = collect(stuck.stderr);
      const writer = stuck.stdin.getWriter();
      const writes = Promise.allSettled(
        Array.from({ length: 8 }, () => writer.write(new Uint8Array(512 * 1024))),
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      await within(5000, stuck[Symbol.asyncDispose]());
      await within(5000, writes);
      assert.equal((await within(5000, output)).byteLength, 0);
      assert.equal((await within(5000, error)).byteLength, 0);
      assert.deepEqual(await stuck.status, { success: false, code: null, signal: "SIGKILL" });

      // A process whose child keeps its pipes open after it dies.
      const held = await guest.spawn(["sh", "-c", "sleep 30 & exec sleep 30"]);
      const held_output = collect(held.stdout);
      await within(5000, held[Symbol.asyncDispose]());
      assert.equal((await within(5000, held_output)).byteLength, 0);

      // Aborting through the signal works the same way.
      const controller = new AbortController();
      const aborted = await guest.spawn(["cat"], { signal: controller.signal });
      const aborted_output = collect(aborted.stdout);
      controller.abort(new Error("stop"));
      await assert.rejects(within(5000, aborted.status), { message: "stop" });
      assert.equal((await within(5000, aborted_output)).byteLength, 0);

      await guest.run(["sh", "-c", "pkill sleep || true"]);
      assert.ok((await host_ends(guest)) <= before);
    });

    await t.test("closes the host's ends once streams finish", async () => {
      const before = await host_ends(guest);
      const results = await Promise.all(
        Array.from({ length: 20 }, (_, index) => guest.run(["cat"], { input: `${index}` })),
      );
      for (const [index, result] of results.entries()) {
        assert.equal(decode(result.stdout), `${index}`);
      }
      // Streams cancelled early, and a stdin given up without closing.
      for (let index = 0; index < 20; index++) {
        const child = await guest.spawn(["sh", "-c", "echo x; sleep 0.05"]);
        await child.stdout.cancel();
        await child.stderr.cancel();
        await child.status;
        await child[Symbol.asyncDispose]();
      }
      assert.ok((await host_ends(guest)) <= before);
    });

    await t.test("runs more than sixteen terminals at once", async () => {
      const before = await host_ends(guest);
      const count = 20;
      const terminals = await Promise.all(
        Array.from({ length: count }, () =>
          guest.spawn(["sh", "-c", "read line; echo got $line"], { terminal: true }),
        ),
      );
      try {
        const outputs = terminals.map((child) => collect(child.stdout));
        const late = await within(10_000, guest.run(["true"]));
        assert.deepEqual(late.status, succeeded);
        for (const [index, child] of terminals.entries()) {
          await child.resize({ rows: 30 + index, columns: 100 });
          const writer = child.stdin.getWriter();
          await writer.write(encode(`t${index}\n`));
          writer.releaseLock();
        }
        for (const [index, child] of terminals.entries()) {
          assert.deepEqual(await within(5000, child.status), succeeded);
          // The terminal echoes the input, then the reply, both with CRLF.
          const text = decode(await within(5000, outputs[index]!));
          assert.ok(text.includes(`got t${index}\r\n`), JSON.stringify(text));
        }
      } finally {
        await Promise.all(terminals.map((child) => child[Symbol.asyncDispose]()));
      }

      // Closed with a read waiting and a background process holding the
      // terminal: closing hangs it up, which ends that one too.
      const shell = await guest.spawn(["sh", "-c", "sleep 30 & exec sleep 30"], {
        terminal: true,
      });
      const output = collect(shell.stdout);
      await within(5000, shell[Symbol.asyncDispose]());
      await within(5000, output);
      await shell.resize({ rows: 10, columns: 10 });

      await guest.run(["sh", "-c", "pkill sleep || true"]);
      assert.ok((await host_ends(guest)) <= before);
    });

    await t.test("settles buffered stdin before its descriptor is reused", async () => {
      // The short-lived background process keeps the old stdin pipe open
      // after close kills the tracked process, holding one injected write in
      // flight long enough for a subsequent spawn to reuse its numeric fd.
      const stopped = await guest.spawn(["sh", "-c", "sleep 0.2 <&0 & exec sleep 30"]);
      const input = stopped.stdin.getWriter();
      for (let offset = 0; offset < large.byteLength; offset += 32 * 1024) {
        await input.write(large.subarray(offset, offset + 32 * 1024));
      }
      await stopped[Symbol.asyncDispose]();

      const replacement = await guest.spawn(["cat"]);
      const output = collect(replacement.stdout);
      await new Promise((resolve) => setTimeout(resolve, 500));
      await replacement.stdin.getWriter().close();
      assert.deepEqual(await output, new Uint8Array());
      assert.deepEqual(await replacement.status, {
        success: true,
        code: 0,
        signal: null,
      });
    });

    await t.test("connects standard descriptors to /dev/null", async () => {
      const child = await guest.spawn(["sleep", "30"], { stdio: ["null", "null", "pipe"] });
      try {
        assert.equal(await guest.fs.readLink(`/proc/${child.pid}/fd/0`), "/dev/null");
        assert.equal(await guest.fs.readLink(`/proc/${child.pid}/fd/1`), "/dev/null");
        assert.equal((await collect(child.stdout)).byteLength, 0);
        await assert.rejects(child.stdin.getWriter().write(new Uint8Array(1)), TypeError);
      } finally {
        await child[Symbol.asyncDispose]();
      }
      // Input ends at once and output is discarded. run() closes stdin, which
      // is fine with no pipe behind it.
      const result = await guest.run(["sh", "-c", "cat; echo lost; echo kept >&2"], {
        stdio: ["null", "null", "pipe"],
      });
      assert.deepEqual(result.status, succeeded);
      assert.equal(result.stdout.byteLength, 0);
      assert.equal(decode(result.stderr), "kept\n");
    });

    await t.test("sends standard error to standard output", async () => {
      const result = await guest.run(["sh", "-c", "echo out; echo err >&2; echo out"], {
        stdio: ["pipe", "pipe", "stdout"],
      });
      assert.deepEqual(result.status, succeeded);
      assert.equal(decode(result.stdout), "out\nerr\nout\n");
      assert.equal(result.stderr.byteLength, 0);
    });

    await t.test("reads standard input from a guest file", async () => {
      const path = `${directory}/input.txt`;
      await guest.fs.writeTextFile(path, "one\ntwo\n");
      await using input = await guest.fs.open(path);
      const result = await guest.run(["cat"], { stdio: [input, "pipe", "pipe"] });
      assert.deepEqual(result.status, succeeded);
      assert.equal(decode(result.stdout), "one\ntwo\n");
      // The process shared the file's offset.
      assert.equal(await input.seek(0, SeekMode.Current), 8);
    });

    await t.test("writes standard output to a guest file", async () => {
      const path = `${directory}/output.txt`;
      {
        await using output = await guest.fs.open(path, { write: true, create: true });
        const result = await guest.run(["sh", "-c", "echo out; echo err >&2"], {
          stdio: ["null", output, "stdout"],
        });
        assert.deepEqual(result, {
          status: succeeded,
          stdout: new Uint8Array(),
          stderr: new Uint8Array(),
        });
      }
      assert.equal(await guest.fs.readTextFile(path), "out\nerr\n");
    });

    await t.test("spawns concurrently on crossed guest files", async () => {
      // Each spawn holds its files only until the agent replies, whatever
      // their order, so crossing them cannot deadlock either the spawns or
      // the files' close.
      const a = await guest.fs.open(`${directory}/a.txt`, { write: true, create: true });
      const b = await guest.fs.open(`${directory}/b.txt`, { write: true, create: true });
      const results = await within(
        10_000,
        Promise.all([
          guest.run(["sh", "-c", "echo 1; echo 2 >&2"], { stdio: ["null", a, b] }),
          guest.run(["sh", "-c", "echo 3; echo 4 >&2"], { stdio: ["null", b, a] }),
        ]),
      );
      await within(10_000, Promise.all([a.close(), b.close()]));
      assert.deepEqual(
        results.map((result) => result.status),
        [succeeded, succeeded],
      );
      const lines = async (path: string) => (await guest.fs.readTextFile(path)).split("\n").sort();
      assert.deepEqual(await lines(`${directory}/a.txt`), ["", "1", "4"]);
      assert.deepEqual(await lines(`${directory}/b.txt`), ["", "2", "3"]);
    });

    await t.test("passes a process only its standard descriptors", async () => {
      // Open files, pipes, and lanes are all close-on-exec on the agent's
      // side, so ls sees fds 0-2 and the directory it opened.
      await using held = await guest.fs.open(`${directory}/large.bin`);
      const result = await guest.run(["ls", "/proc/self/fd"], { stdio: [held, "pipe", "pipe"] });
      assert.equal(decode(result.stdout), "0\n1\n2\n3\n");
    });

    await t.test("closes a finished process's stdin that nobody used", async () => {
      const before = await host_ends(guest);
      for (let i = 0; i < 5; i++) {
        const child = await guest.spawn(["true"]);
        await Promise.all([collect(child.stdout), collect(child.stderr), child.status]);
      }
      for (let tries = 0; (await host_ends(guest)) > before; tries++) {
        assert.ok(tries < 50, "each process left a pipe open");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });

    await t.test("copies what is written to stdin, even from a Buffer", async () => {
      await using child = await guest.spawn(["cat"]);
      const stdin = child.stdin.getWriter();
      // More than the guest's pipe holds, so part of it waits on the host.
      const buffer = Buffer.alloc(100_000, "a");
      await stdin.write(buffer);
      buffer.fill("b");
      await stdin.write(buffer);
      const [output] = await Promise.all([collect(child.stdout), stdin.close()]);
      assert.ok(decode(output) === "a".repeat(100_000) + "b".repeat(100_000));
    });

    await t.test("rejects invalid stdio before spawning", async () => {
      const closed = await guest.fs.open(`${directory}/large.bin`);
      await closed.close();
      for (const options of [
        { terminal: true, stdio: ["pipe", "pipe", "pipe"] },
        { stdio: ["stdout", "pipe", "pipe"] },
        { stdio: ["pipe", "pipe"] },
        { stdio: ["pipe", "pipe", "file"] },
        { stdio: [closed, "pipe", "pipe"] },
      ]) {
        await assert.rejects(guest.spawn(["true"], options as never), TypeError);
      }
      assert.deepEqual((await guest.run(["true"])).status, succeeded);
    });

    await t.test("reaps adopted orphan processes", async () => {
      const pid_file = `${directory}/orphan.pid`;
      const orphaned = await guest.spawn([
        "sh",
        "-c",
        `sh -c 'sleep 0.1' & echo $! > "${pid_file}"`,
      ]);
      assert.deepEqual(await orphaned.status, {
        success: true,
        code: 0,
        signal: null,
      });

      const orphan_pid = new TextDecoder().decode(await guest.fs.readFile(pid_file)).trim();
      const deadline = Date.now() + 5000;
      for (;;) {
        try {
          await guest.fs.stat(`/proc/${orphan_pid}`);
        } catch (error) {
          if (error instanceof SystemError && error.code === "ENOENT") break;
          throw error;
        }
        if (Date.now() >= deadline) assert.fail(`orphan ${orphan_pid} was not reaped`);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    });
  } finally {
    await guest.fs.remove(directory, { recursive: true });
  }
});

const EMFILE = 24;

guest_test("the session outlives running out of descriptors", async (_t, { spawn }) => {
  const guest = await spawn();
  const path = "/tmp/descriptors";
  await guest.fs.writeTextFile(path, "");
  const files: FsFile[] = [];
  const full = (error: unknown) => error instanceof SystemError && error.errno === EMFILE;
  await assert.rejects(async () => {
    while (files.length < 10_000) files.push(await guest.fs.open(path));
  }, full);
  // Calls at once need lanes of their own, each with a descriptor.
  const calls = await Promise.allSettled(Array.from({ length: 8 }, () => guest.fs.stat("/")));
  assert.ok(calls.some(({ status }) => status === "fulfilled"));
  for (const file of files) await file.close();
  assert.deepEqual((await guest.run(["true"])).status, succeeded);
});

// A machine with the agent and the test system as its root, and no console.
async function boot_without_console() {
  const agent = guestAgent();
  const machine = await bootMachine({
    cpus: 1,
    bootConsole: console_output(),
    devices: [agent, rootDevice()],
  });
  try {
    const guest = await agent.init(machine);
    await mountRoot(guest);
    return { machine, guest };
  } catch (error) {
    await machine[Symbol.asyncDispose]();
    throw error;
  }
}

// Without a console the kernel starts the agent with no stdio descriptors, so
// child stdio pipes must not be allocated in their place.
test("guest without a console", async (t) => {
  const { machine, guest } = await boot_without_console();
  try {
    await t.test("streams stdin, stdout, and stderr separately", async () => {
      const child = await guest.spawn(["sh", "-c", "cat; printf error >&2"]);
      const output = collect(child.stdout);
      const error = collect(child.stderr);
      const stdin = child.stdin.getWriter();
      await stdin.write(new TextEncoder().encode("input"));
      await stdin.close();
      const [stdout, stderr, status] = await Promise.all([output, error, child.status]);
      assert.equal(new TextDecoder().decode(stdout), "input");
      assert.equal(new TextDecoder().decode(stderr), "error");
      assert.deepEqual(status, { success: true, code: 0, signal: null });
    });

    await t.test("collects successful runs", async () => {
      const result = await guest.run(["sh", "-c", "printf output; printf error >&2"]);
      assert.deepEqual(result.status, { success: true, code: 0, signal: null });
      assert.equal(new TextDecoder().decode(result.stdout), "output");
      assert.equal(new TextDecoder().decode(result.stderr), "error");
    });

    await t.test("rejects missing programs", () => assert_missing_program(guest));
  } finally {
    await machine[Symbol.asyncDispose]();
  }
});

// The agent alone on an initramfs with BusyBox, driven over raw sessions:
// no system disk or root transition.
async function boot_agent_alone() {
  const vsock = vsockDevice();
  const machine = await bootMachine({
    cpus: 1,
    devices: [vsock],
    initramfs: [busybox_initramfs, agent_initramfs],
  });
  const connect = async () => {
    const deadline = Date.now() + 30_000;
    for (;;) {
      try {
        return await GuestSession.connect(vsock, { timeoutMs: 1000 });
      } catch (error) {
        if (Date.now() >= deadline) throw error;
      }
    }
  };
  return { vsock, machine, connect };
}

const fails = (code: string) => (error: unknown) =>
  error instanceof SystemError && error.code === code;

// Closes a host end the way ChildProcess does: cancel what waits on it with
// the poller, then close.
async function close_end(session: GuestSession, fd: GuestFd | null) {
  if (!fd) return;
  session.poller.cancel(fd);
  await fd.close();
}

// Reads a host end to its end of file.
async function read_all(session: GuestSession, fd: GuestFd) {
  const chunks: Uint8Array[] = [];
  for (;;) {
    const chunk = await session.poller.read(fd, 4096);
    if (chunk.byteLength === 0) break;
    chunks.push(chunk);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

const busybox_env = ["PATH=/bin:/usr/bin:/sbin:/usr/sbin"];

test("session teardown", async (t) => {
  await t.test("cleans resources before accepting a fresh session", async () => {
    const { vsock, machine, connect } = await boot_agent_alone();
    try {
      const first = await connect();

      // Terminals need devpts, which only a boot would have mounted.
      await mkdirat(first, "/dev/pts", 0o755).catch(() => {});
      await mount(first, "devpts", "/dev/pts", "devpts", 0, null);

      // Runs a command with its output on a pipe and no input, and returns
      // its exit status and output once it exits.
      const run = async (argv: string[]) => {
        const child = await spawn_stdio(first, argv, "/tmp", busybox_env, ["null", "pipe", "null"]);
        const output = await read_all(first, child.stdout!);
        const { status } = await child.child.status;
        await close_end(first, child.stdout);
        return { status, output };
      };

      const fifoPath = "/tmp/session-teardown-fifo";
      assert.equal((await run(["mkfifo", fifoPath])).status, 0);

      const abandoned = await openat(first, "/tmp", O.RDONLY, 0);
      const { output: orphan } = await run([
        "sh",
        "-c",
        "sleep 30 </dev/null >/dev/null 2>&1 & echo $!",
      ]);
      const orphanPid = Number(orphan.trim());

      // Processes outside the session's process group: one that started its
      // own session, and a terminal process, which always leads one.
      const { output: escaped } = await run([
        "sh",
        "-c",
        "setsid sleep 30 </dev/null >/dev/null 2>&1 & echo $!",
      ]);
      const escapedPid = Number(escaped.trim());
      const terminal = await spawn_terminal(first, ["sleep", "30"], "/tmp", busybox_env, {
        rows: 24,
        columns: 80,
      });
      // A read waiting on the terminal, and an exit awaited, when the
      // session goes away.
      const waiting_read = first.poller.read(terminal.terminal, 64);
      const waiting_status = terminal.child.status;
      void waiting_read.catch(() => {});
      void waiting_status.catch(() => {});

      const blocked = openat(first, fifoPath, O.RDONLY, 0);
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.ok((await getpid(first)) > 1);
      first.close();
      await assert.rejects(blocked);
      await assert.rejects(within(5000, waiting_read));
      await assert.rejects(within(5000, waiting_status));

      const second = await GuestSession.connect(vsock);
      try {
        const replacement = await openat(second, "/tmp", O.RDONLY, 0);
        // Lane sockets also consume descriptors, so their exact allocation
        // order may differ. Re-entering the old descriptor range proves the
        // abandoned session-owned file was closed.
        assert.ok(replacement.fd <= abandoned.fd);
        await replacement.close();
        for (const pid of [orphanPid, escapedPid, terminal.child.pid]) {
          await assert.rejects(kill(second, pid, 0), fails("ESRCH"));
        }
      } finally {
        second.close();
      }
    } finally {
      await machine[Symbol.asyncDispose]();
    }
  });
});

test("agent protocol", async (t) => {
  const { vsock, machine, connect } = await boot_agent_alone();
  try {
    await t.test("rejects an unknown greeting and accepts a new session", async () => {
      (await connect()).close();
      const wrong = await vsock.connect(1024);
      try {
        await wrong.write(new Uint8Array(8));
        assert.equal((await wrong.readExactly(8)).byteLength, 0);
      } finally {
        wrong.close();
      }
      const session = await connect();
      try {
        assert.ok(session.epoll > 2);
      } finally {
        session.close();
      }
    });

    await t.test("validates file actions", async () => {
      const session = await connect();
      try {
        const sh = (script: string, actions: FileAction[], flags: number = SPAWN.SETSIGDEF) =>
          session.poller.spawn(() =>
            spawn(session, ["/bin/sh", "-c", script], "/", ["PATH=/bin"], flags, actions),
          );
        const dev_null = (newfd: number): FileAction => ({
          op: "open",
          path: "/dev/null",
          oflag: O.RDWR,
          newfd,
        });

        // Descriptors that are not open, or cannot be.
        await assert.rejects(sh(":", [{ op: "dup2", fd: 1000, newfd: 0 }]), fails("EBADF"));
        await assert.rejects(sh(":", [{ op: "dup2", fd: -1, newfd: 0 }]), fails("EBADF"));
        await assert.rejects(sh(":", [{ op: "close", fd: -1 }]), fails("EBADF"));
        // Wherever it is in the list, as long as the list parses.
        const bad: FileAction = { op: "dup2", fd: -1, newfd: 0 };
        const fine: FileAction = { op: "close", fd: 9 };
        await assert.rejects(sh(":", [bad, fine]), fails("EBADF"));
        await assert.rejects(sh(":", [fine, bad, fine]), fails("EBADF"));
        await assert.rejects(sh(":", [bad, { op: "chdir" } as never]), fails("EINVAL"));
        // A path that does not exist reads like a missing program, also when
        // PATH is searched, and paths the agent cannot parse.
        const missing: FileAction = { op: "open", path: "/no/such", oflag: O.RDONLY, newfd: 0 };
        await assert.rejects(sh(":", [missing]), fails("ENOENT"));
        await assert.rejects(
          session.poller.spawn(() =>
            spawn(session, ["true"], "/", ["PATH=/bin"], SPAWN.SETSIGDEF, [missing]),
          ),
          fails("ENOENT"),
        );
        await assert.rejects(
          sh(":", [{ op: "open", path: "/dev/\0null", oflag: O.RDONLY, newfd: 0 }]),
          fails("EINVAL"),
        );
        await assert.rejects(
          sh(":", [{ op: "open", path: "/".repeat(5000), oflag: O.RDONLY, newfd: 0 }]),
          fails("EINVAL"),
        );
        // Malformed lists and flags.
        await assert.rejects(sh(":", [{ op: "chdir" } as never]), fails("EINVAL"));
        await assert.rejects(
          sh(
            ":",
            Array.from({ length: 65 }, () => ({ op: "close", fd: 9 }) as const),
          ),
          fails("EINVAL"),
        );
        await assert.rejects(sh(":", [], 4), fails("EINVAL"));

        // The lane survives every rejection, and the actions run in order:
        // a closed stdin, and output in a file that stderr shares.
        const child = await sh("test -e /proc/$$/fd/0 || { echo out; echo err >&2; exit 9; }", [
          { op: "close", fd: 0 },
          {
            op: "open",
            path: "/tmp/actions",
            oflag: O.WRONLY | O.CREAT | O.TRUNC,
            mode: 0o644,
            newfd: 1,
          },
          { op: "dup2", fd: 1, newfd: 2 },
        ]);
        assert.deepEqual(await child.status, { code: CLD.EXITED, status: 9 });
        await using written = await openat(session, "/tmp/actions", O.RDONLY, 0);
        assert.equal(new TextDecoder().decode(await read(written, 64)), "out\nerr\n");
        assert.deepEqual(await (await sh(":", [dev_null(0)])).status, {
          code: CLD.EXITED,
          status: 0,
        });
      } finally {
        session.close();
      }
    });

    await t.test("runs the file actions once, then searches PATH", async () => {
      const session = await connect();
      try {
        const run_true = async (path: string, actions: FileAction[] = []) => {
          const child = await session.poller.spawn(() =>
            spawn(session, ["true"], "/", [`PATH=${path}`], SPAWN.SETSIGDEF, actions),
          );
          return (await child.status).status;
        };
        const create = async (path: string, text: string, mode: number) => {
          await using file = await openat(session, path, O.WRONLY | O.CREAT | O.TRUNC, mode);
          await write(file, new TextEncoder().encode(text));
        };

        // An exclusive create fails if it runs again for /bin after /missing.
        const exclusive: FileAction = {
          op: "open",
          path: "/tmp/exclusive",
          oflag: O.WRONLY | O.CREAT | O.EXCL,
          mode: 0o644,
          newfd: 1,
        };
        assert.equal(await run_true("/missing:/bin", [exclusive]), 0);

        // A script whose interpreter is missing fails with ENOENT, which
        // moves on; one that cannot be executed is remembered as EACCES.
        await mkdirat(session, "/tmp/broken", 0o755);
        await create("/tmp/broken/true", "#!/no/such/interpreter\n", 0o755);
        assert.equal(await run_true("/tmp/broken:/bin"), 0);
        await mkdirat(session, "/tmp/unexecutable", 0o755);
        await create("/tmp/unexecutable/true", "", 0o644);
        await assert.rejects(run_true("/tmp/unexecutable:/missing"), fails("EACCES"));
        await assert.rejects(run_true("/missing:/tmp/broken"), fails("ENOENT"));
      } finally {
        session.close();
      }
    });

    await t.test("waits for many children and pipes on one session", async () => {
      const session = await connect();
      try {
        const stdio = ["pipe", "pipe", "null"] as const;
        // Every child blocks on stdin with a pending stdout read and exit wait.
        const count = 24;
        const blocked = await within(
          20_000,
          Promise.all(
            Array.from({ length: count }, () =>
              spawn_stdio(session, ["cat"], "/", busybox_env, [...stdio]),
            ),
          ),
        );
        const outputs = blocked.map((child) => read_all(session, child.stdout!));
        const statuses = blocked.map((child) => child.child.status);

        // The next one still starts, runs, and is reaped.
        const late = await within(
          10_000,
          spawn_stdio(session, ["echo", "late"], "/", busybox_env, ["null", "pipe", "null"]),
        );
        assert.equal(await within(5000, read_all(session, late.stdout!)), "late\n");
        assert.deepEqual(await within(5000, late.child.status), { code: CLD.EXITED, status: 0 });
        await close_end(session, late.stdout);

        for (const [index, child] of blocked.entries()) {
          const data = new TextEncoder().encode(`child ${index}\n`);
          assert.equal(await session.poller.write(child.stdin!, data), data.byteLength);
          await close_end(session, child.stdin);
        }
        for (const [index, child] of blocked.entries()) {
          assert.equal(await within(5000, outputs[index]!), `child ${index}\n`);
          assert.deepEqual(await within(5000, statuses[index]!), { code: CLD.EXITED, status: 0 });
          await close_end(session, child.stdout);
        }

        // Many quick exits at once, each reported with its own status.
        const quick = await Promise.all(
          Array.from({ length: 64 }, (_, index) =>
            session.poller.spawn(() =>
              spawn(session, ["sh", "-c", `exit ${index}`], "/", busybox_env, SPAWN.SETSIGDEF, []),
            ),
          ),
        );
        const exits = await within(30_000, Promise.all(quick.map((child) => child.status)));
        assert.deepEqual(
          exits,
          quick.map((_, index) => ({ code: CLD.EXITED, status: index })),
        );

        // Killed, then killed again once reaped, which does nothing.
        const sleeper = await session.poller.spawn(() =>
          spawn(session, ["sleep", "30"], "/", busybox_env, SPAWN.SETSIGDEF, []),
        );
        await sleeper.kill(9);
        assert.deepEqual(await within(5000, sleeper.status), { code: CLD.KILLED, status: 9 });
        await sleeper.kill(9);

        // A cancelled read rejects at once, and the end can then be closed.
        const quiet = await spawn_stdio(session, ["sleep", "30"], "/", busybox_env, [
          "null",
          "pipe",
          "null",
        ]);
        const waiting = session.poller.read(quiet.stdout!, 64);
        await new Promise((resolve) => setTimeout(resolve, 50));
        session.poller.cancel(quiet.stdout!);
        await assert.rejects(within(5000, waiting));
        await quiet.stdout!.close();
        await quiet.child.kill(9);
        assert.deepEqual(await within(5000, quiet.child.status), { code: CLD.KILLED, status: 9 });
      } finally {
        session.close();
      }
    });
  } finally {
    await machine[Symbol.asyncDispose]();
  }
});

// Without a console device the agent starts with no standard descriptors.
// Pipes must not take their numbers, or spawn errors are misreported.
test("reports failed spawns in a machine without a console", async () => {
  const { machine, guest } = await boot_without_console();
  try {
    for (const [argv, code] of [
      [["/no/such"], "ENOENT"],
      [["no-such-command"], "ENOENT"],
      [["/etc"], "EACCES"],
    ] as const) {
      await assert.rejects(guest.spawn(argv), fails(code));
      const result = await guest.run(["true"]);
      assert.deepEqual(result.status, { success: true, code: 0, signal: null });
    }
  } finally {
    await machine[Symbol.asyncDispose]();
  }
});
