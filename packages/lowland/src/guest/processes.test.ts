import assert from "node:assert/strict";
import test from "node:test";
import { vsockDevice } from "../machine/index.ts";
import { guestAgent, SystemError } from "./index.ts";
import { read_artifact } from "../../test/artifact.ts";
import { memory_accounting } from "../../test/disks.ts";
import { boot_system, guest_test } from "../../test/guest.ts";
import { assert_bytes, collect, compile_wat, pattern_bytes } from "../../test/helpers.ts";

guest_test("processes", async (t, fixture) => {
  const guest = await fixture.spawn();
  const directory = "/tmp/processes";
  await guest.fs.mkdir(directory);
  try {
    const large = pattern_bytes(256 * 1024);
    await guest.fs.writeFile(`${directory}/large.bin`, large);
    await t.test("streams stdio and configures the environment", async () => {
      const child = await guest.exec(["sh", "-c", 'cat; printf \'%s:%s\' "$GREETING" "$PWD" >&2'], {
        cwd: directory,
        env: { GREETING: "hello" },
      });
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
      const concurrent = await Promise.all([guest.exec(["cat"]), guest.exec(["cat"])]);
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
        assert_bytes(await output, large.subarray(index * 32 * 1024, (index + 1) * 32 * 1024));
        assert.equal((await error).byteLength, 0);
        assert.deepEqual(await status, { success: true, code: 0, signal: null });
      }
    });

    await t.test("kills processes with signals", async () => {
      const signalled = await guest.exec(["sleep", "30"]);
      await signalled.kill("SIGTERM");
      assert.deepEqual(await signalled.status, {
        success: false,
        code: 0,
        signal: "SIGTERM",
      });
    });

    await t.test("reports fatal process signals", async () => {
      const crashed = await guest.exec(["sh", "-c", "kill -SEGV $$"]);
      assert.deepEqual(await crashed.status, {
        success: false,
        code: 0,
        signal: 11,
      });
    });

    await t.test("counts the memory of processes and their children", async () => {
      const program = `${directory}/memory-accounting`;
      await guest.fs.writeFile(program, await read_artifact(memory_accounting));
      await guest.fs.chmod(program, 0o755);
      const child = await guest.exec([program]);
      const [stdout, status] = await Promise.all([collect(child.stdout), child.status]);
      assert.equal(new TextDecoder().decode(stdout), "");
      assert.deepEqual(status, { success: true, code: 0, signal: null });
    });

    await t.test("isolates user module traps to the offending process", async () => {
      const survivor = await guest.exec(["cat"]);
      const survivor_output = collect(survivor.stdout);
      const crashed = await guest.exec(["/tmp/user-trap"]);
      assert.deepEqual(await crashed.status, {
        success: false,
        code: 0,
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

      const after = await guest.exec(["true"]);
      assert.deepEqual(await after.status, {
        success: true,
        code: 0,
        signal: null,
      });
    });

    await t.test("runs only programs built for this kernel's ABI", async () => {
      const run = async (name: string) => {
        const source = new URL(`../../test/fixtures/${name}.wat`, import.meta.url);
        await guest.fs.writeFile(`${directory}/abi`, compile_wat(source), { mode: 0o755 });
        return await guest.run([`${directory}/abi`]);
      };
      assert.equal((await run("abi")).status.code, 7);
      for (const program of ["abi-64-bit", "abi-unknown-import", "abi-copy-siginfo"]) {
        await assert.rejects(run(program), { name: "SystemError", message: "E8" }); // ENOEXEC
      }
    });

    await t.test(
      "binfmt_misc passes the program path and arguments to its interpreter",
      async () => {
        const program = `${directory}/foreign`;
        const run = () => guest.run([program, "one", "two words"]);
        const unknown = { name: "SystemError", message: "E8" }; // ENOEXEC
        await guest.fs.writeTextFile(program, "OTHER", { mode: 0o755 });
        await assert.rejects(run(), unknown);

        const formats = "/proc/sys/fs/binfmt_misc";
        await guest.mount("binfmt_misc", formats, { type: "binfmt_misc" });
        await guest.fs.writeTextFile(`${formats}/register`, ":other:M::OTHER::/usr/bin/echo:");
        const { status, stdout } = await run();
        assert.ok(status.success);
        assert.equal(new TextDecoder().decode(stdout), `${program} one two words\n`);

        await guest.fs.writeTextFile(`${formats}/other`, "-1");
        await assert.rejects(run(), unknown);
      },
    );

    await t.test("reports explicit exit statuses", async () => {
      const exited = await guest.exec(["sh", "-c", "exit 37"]);
      assert.deepEqual(await exited.status, {
        success: false,
        code: 37,
        signal: null,
      });
    });

    await t.test("resolves commands from the supplied PATH and cwd", async () => {
      const bin = `${directory}/custom-bin`;
      await guest.fs.mkdir(bin);
      const command = `${bin}/path-command`;
      await guest.fs.writeTextFile(command, '#!/bin/sh\nprintf \'%s:%s\' "$PATH" "$PWD"\n');
      await guest.fs.chmod(command, 0o755);

      const child = await guest.exec(["path-command"], {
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

    await t.test("aborts processes", async () => {
      const abort_controller = new AbortController();
      const aborted = await guest.exec(["sleep", "30"], {
        signal: abort_controller.signal,
      });
      const abort_reason = new Error("cancel process");
      abort_controller.abort(abort_reason);
      await assert.rejects(aborted.status, (error) => error === abort_reason);
    });

    await t.test("does not start a process that is aborted first", async () => {
      const reason = new Error("never mind");
      const abort_run = async (delay?: number) => {
        const controller = new AbortController();
        const run = guest.run(["touch", `${directory}/started`], { signal: controller.signal });
        const rejected = assert.rejects(run, (error) => error === reason);
        if (delay !== undefined) await new Promise((resolve) => setTimeout(resolve, delay));
        controller.abort(reason);
        await rejected;
      };
      await abort_run();

      // The second time shows that a call that gave up holds no place.
      for (let i = 0; i < 2; i++) {
        const running = await Promise.all(
          Array.from({ length: 8 }, () => guest.exec(["sleep", "30"])),
        );
        await abort_run(20);
        await Promise.all(running.map((process) => process.kill()));
        await Promise.all(running.map((process) => process.status));
      }
      await assert.rejects(guest.fs.stat(`${directory}/started`), { code: "ENOENT" });
    });

    await t.test("stops collecting the output of a background process", async () => {
      const signal = AbortSignal.timeout(500);
      const run = guest.run(["sh", "-c", "sleep 30 & echo done"], { signal });
      await assert.rejects(run, { name: "TimeoutError" });
    });

    await t.test("rejects input for a closed process", async () => {
      const closed = await guest.exec(["cat"]);
      await closed.close();
      const written = closed.stdin.getWriter().write(new Uint8Array(1));
      await assert.rejects(written, /the process is closed/);
    });

    await t.test("settles buffered stdin before its descriptor is reused", async () => {
      // The short-lived background process keeps the old stdin pipe open
      // after close kills the tracked process, holding one injected write in
      // flight long enough for a subsequent spawn to reuse its numeric fd.
      const stopped = await guest.exec(["sh", "-c", "sleep 0.2 <&0 & exec sleep 30"]);
      const input = stopped.stdin.getWriter();
      for (let offset = 0; offset < large.byteLength; offset += 32 * 1024) {
        await input.write(large.subarray(offset, offset + 32 * 1024));
      }
      await stopped.close();

      const replacement = await guest.exec(["cat"]);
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

    await t.test("reaps adopted orphan processes", async () => {
      const pid_file = `${directory}/orphan.pid`;
      const orphaned = await guest.exec([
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

test("disconnecting ends everything the session started, and nothing else", async () => {
  const agent = guestAgent();
  const { machine, guest } = await boot_system([], agent);
  try {
    await guest.run(["mkfifo", "/tmp/fifo"]);
    // It left the shell's process group and session.
    const { stdout } = await guest.run([
      "sh",
      "-c",
      "setsid sleep 30 </dev/null >/dev/null 2>&1 & echo $!",
    ]);
    const pid = Number(new TextDecoder().decode(stdout));
    assert.ok((await guest.fs.stat(`/proc/${pid}`)).isDirectory);
    const blocked = assert.rejects(guest.fs.open("/tmp/fifo"));
    const cancelled = Promise.withResolvers<unknown>();
    const silent = new ReadableStream({ cancel: cancelled.resolve });
    const writing = assert.rejects(guest.fs.writeFile("/tmp/file", silent), /session closed/);
    while (!silent.locked) await new Promise((resolve) => setTimeout(resolve, 10));
    await assert.rejects(agent.connect(machine), /already active/);

    guest.disconnect();
    await blocked;
    await writing;
    assert.match(String(await cancelled.promise), /session closed/);
    assert.equal(silent.locked, false);
    await assert.rejects(guest.run(["true"]));

    const again = await agent.connect(machine);
    await assert.rejects(again.fs.stat(`/proc/${pid}`), { code: "ENOENT" });
    assert.equal((await again.run(["test", "-p", "/tmp/fifo"])).status.success, true);
  } finally {
    machine.close();
    await machine.closed;
  }
});

test("closing a process leaves its files open for a read that is still on its way", async () => {
  const vsock = vsockDevice();
  const late = Promise.withResolvers<void>();
  let hold = false;
  const connect: typeof vsock.connect = async (...args) => {
    const held = hold;
    hold = false;
    if (held) await late.promise;
    return vsock.connect(...args);
  };
  const { machine, guest } = await boot_system([], guestAgent({ ...vsock, connect }));
  try {
    await guest.fs.writeTextFile("/tmp/file", "contents");
    // Waiting for the process takes the free connection, so the first read
    // needs a new one.
    hold = true;
    const child = await guest.exec(["sleep", "30"]);
    await child.close();
    await child.status;
    assert.equal(hold, false);

    const files = await Promise.all([1, 2, 3, 4].map(() => guest.fs.open("/tmp/file")));
    late.resolve();
    assert.equal(await new Response(child.stdout).text(), "");
    for (const file of files) assert.equal(await new Response(file.readable).text(), "contents");
  } finally {
    machine.close();
    await machine.closed;
  }
});
