import assert from "node:assert/strict";
import test from "node:test";
import { exitCode, guestAgent, SeekMode, SystemError } from "./index.ts";
import { memory_accounting } from "../../test/assets.ts";
import abi_64_bit from "../../test/fixtures/abi-64-bit.wat.ts";
import abi_copy_siginfo from "../../test/fixtures/abi-copy-siginfo.wat.ts";
import abi_unknown_import from "../../test/fixtures/abi-unknown-import.wat.ts";
import abi from "../../test/fixtures/abi.wat.ts";
import { boot_system, guest_test } from "../../test/guest.ts";
import { collect, pattern_bytes } from "../../test/helpers.ts";

guest_test("processes", async (t, fixture) => {
  const guest = await fixture.spawn();
  const directory = "/tmp/processes";
  await guest.fs.mkdir(directory);
  try {
    const large = pattern_bytes(256 * 1024);
    await guest.fs.writeFile(`${directory}/large.bin`, large);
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
      // Its pid may be another process's by now.
      await signalled.kill("SIGKILL");
    });

    await t.test("reports fatal process signals", async () => {
      const crashed = await guest.spawn(["sh", "-c", "kill -SEGV $$"]);
      assert.deepEqual(await crashed.status, {
        success: false,
        code: null,
        signal: 11,
      });
    });

    await t.test("counts the memory of processes and their children", async () => {
      const program = `${directory}/memory-accounting`;
      await guest.fs.writeFile(program, memory_accounting);
      await guest.fs.chmod(program, 0o755);
      const child = await guest.spawn([program]);
      const [stdout, status] = await Promise.all([collect(child.stdout), child.status]);
      assert.equal(new TextDecoder().decode(stdout), "");
      assert.deepEqual(status, { success: true, code: 0, signal: null });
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

    await t.test("runs only programs built for this kernel's ABI", async () => {
      const run = async (program: Uint8Array) => {
        await guest.fs.writeFile(`${directory}/abi`, program, { mode: 0o755 });
        return await guest.run([`${directory}/abi`]);
      };
      assert.equal((await run(abi)).status.code, 7);
      for (const program of [abi_64_bit, abi_unknown_import, abi_copy_siginfo]) {
        await assert.rejects(run(program), { name: "SystemError", code: "ENOEXEC" });
      }
    });

    await t.test("reports explicit exit statuses", async () => {
      const exited = await guest.spawn(["sh", "-c", "exit 37"]);
      assert.deepEqual(await exited.status, {
        success: false,
        code: 37,
        signal: null,
      });
      assert.equal(exitCode(await exited.status), 37);
    });

    await t.test("feeds run() its input", async () => {
      const text = await guest.run(["sort"], { input: "b\na\n" });
      assert.equal(new TextDecoder().decode(text.stdout), "a\nb\n");
      const bytes = await guest.run(["cat"], { input: large });
      assert.deepEqual(new Uint8Array(bytes.stdout), large);
      // A command that stops reading early is no failure of run(), and nor is
      // an input that never ends.
      const head = await guest.run(["head", "-c", "1"], { input: new Uint8Array(1 << 20) });
      assert.equal(head.stdout.byteLength, 1);
      let cancelled = false;
      const open = new ReadableStream<Uint8Array>({
        cancel() {
          cancelled = true;
        },
      });
      assert.equal((await guest.run(["true"], { input: open })).status.success, true);
      assert.deepEqual([cancelled, open.locked], [true, false]);
      // Nor does it matter that a process left behind has the input open.
      const left = await guest.run(["sh", "-c", "sleep 3 <&0 >/dev/null 2>&1 &"], {
        input: new Uint8Array(1 << 20),
      });
      assert.equal(left.status.success, true);
    });

    await t.test("connects stdio to /dev/null", async () => {
      const child = await guest.spawn(["sleep", "30"], { stdio: ["null", "null", "pipe"] });
      for (const fd of [0, 1]) {
        assert.equal(await guest.fs.readLink(`/proc/${child.pid}/fd/${fd}`), "/dev/null");
      }
      assert.equal((await collect(child.stdout)).byteLength, 0);
      await assert.rejects(child.stdin.getWriter().write(new Uint8Array(1)), TypeError);
      await child.close();

      const command = ["sh", "-c", "cat; echo lost; echo kept >&2"];
      const result = await guest.run(command, { stdio: ["null", "null", "pipe"] });
      assert.equal(result.status.success, true);
      assert.equal(result.stdout.byteLength, 0);
      assert.equal(new TextDecoder().decode(result.stderr), "kept\n");
    });

    await t.test("ends a program that writes to a closed pipe", async () => {
      const { stdout, stderr } = await guest.run(["sh", "-c", "yes | head -n 1"]);
      assert.equal(new TextDecoder().decode(stdout), "y\n");
      assert.equal(new TextDecoder().decode(stderr), "");
    });

    await t.test("sends stderr to stdout", async () => {
      const command = ["sh", "-c", "echo out; echo err >&2; echo out"];
      const result = await guest.run(command, { stdio: ["pipe", "pipe", "stdout"] });
      assert.equal(new TextDecoder().decode(result.stdout), "out\nerr\nout\n");
      assert.equal(result.stderr.byteLength, 0);
    });

    await t.test("connects stdio to guest files", async () => {
      await guest.fs.writeTextFile(`${directory}/input`, "one\ntwo\n");
      const input = await guest.fs.open(`${directory}/input`);
      const [a, b] = await Promise.all(
        ["a", "b"].map((name) =>
          guest.fs.open(`${directory}/${name}`, { write: true, create: true }),
        ),
      );
      const { stdout } = await guest.run(["cat"], { stdio: [input, "pipe", "pipe"] });
      assert.equal(new TextDecoder().decode(stdout), "one\ntwo\n");
      // The process shared the file's offset.
      assert.equal(await input.seek(0, SeekMode.Current), 8);

      const script = (name: string) => ["sh", "-c", `echo ${name} out; echo ${name} err >&2`];
      const running = [
        guest.run(script("1"), { stdio: ["null", a!, b!] }),
        guest.run(script("2"), { stdio: ["null", b!, a!] }),
        guest.run(["ls", "/proc/self/fd"], { stdio: [input, "pipe", "pipe"] }),
      ];
      // Closing a file waits for the processes that are being given it.
      const closing = Promise.all([input, a!, b!].map((file) => file.close()));
      const [, , listed] = await Promise.all(running);
      await closing;
      const lines = async (name: string) =>
        (await guest.fs.readTextFile(`${directory}/${name}`)).trim().split("\n").sort();
      assert.deepEqual(await lines("a"), ["1 out", "2 err"]);
      assert.deepEqual(await lines("b"), ["1 err", "2 out"]);
      // A process gets no other open file. The last is the directory it lists.
      assert.equal(new TextDecoder().decode(listed!.stdout), "0\n1\n2\n3\n");

      const closed = guest.run(["true"], { stdio: [input, "pipe", "pipe"] });
      await assert.rejects(closed, { message: "file is closed" });
      const both = guest.run(["cat"], { input: "x", stdio: ["null", "pipe", "pipe"] });
      await assert.rejects(both, TypeError);
      // @ts-expect-error only stderr can go to stdout
      await assert.rejects(guest.spawn(["cat"], { stdio: ["stdout", "pipe", "pipe"] }), TypeError);
    });

    await t.test("reports an input that fails, once the command has ended", async () => {
      const failure = new Error("the input failed");
      const chunks = [new TextEncoder().encode("partial\n")];
      const input = new ReadableStream<Uint8Array>({
        pull(controller) {
          const chunk = chunks.shift();
          if (chunk) controller.enqueue(chunk);
          else controller.error(failure);
        },
      });
      const command = ["sh", "-c", `cat >${directory}/partial`];
      await assert.rejects(guest.run(command, { input }), (error) => error === failure);
      assert.equal(await guest.fs.readTextFile(`${directory}/partial`), "partial\n");

      const locked = new ReadableStream<Uint8Array>();
      locked.getReader();
      await assert.rejects(guest.run(["cat"], { input: locked }), TypeError);
      const unread = new ReadableStream<Uint8Array>();
      await assert.rejects(guest.run(["missing"], { input: unread }), { code: "ENOENT" });
      assert.equal(unread.locked, false);
    });

    await t.test("copies what is written to stdin, even from a Buffer", async () => {
      const child = await guest.spawn(["cat"]);
      const writer = child.stdin.getWriter();
      // More than the guest's pipe holds, so part of it waits on the host.
      const buffer = Buffer.alloc(100_000, "a");
      await writer.write(buffer);
      buffer.fill("b");
      const [output] = await Promise.all([collect(child.stdout), writer.close()]);
      assert.equal(new TextDecoder().decode(output), "a".repeat(100_000));
    });

    await t.test("makes stdin wait for a guest that doesn't read", async () => {
      const child = await guest.spawn(["sleep", "30"]);
      const writer = child.stdin.getWriter();
      await writer.write(new Uint8Array(1 << 20));
      const waiting = writer.write(new Uint8Array(1)).then(
        () => "settled",
        () => "settled",
      );
      const later = new Promise((resolve) => setTimeout(resolve, 200, "waiting"));
      assert.equal(await Promise.race([waiting, later]), "waiting");
      await writer.abort();
      assert.equal((await child.status).signal, "SIGKILL");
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

    await t.test("aborts processes", async () => {
      const abort_controller = new AbortController();
      const aborted = await guest.spawn(["sleep", "30"], {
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
          Array.from({ length: 8 }, () => guest.spawn(["sleep", "30"])),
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
      const closed = await guest.spawn(["cat"]);
      await closed.close();
      const written = closed.stdin.getWriter().write(new Uint8Array(1));
      await assert.rejects(written, /the process is closed/);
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
      await stopped.close();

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
    await machine.close();
  }
});
