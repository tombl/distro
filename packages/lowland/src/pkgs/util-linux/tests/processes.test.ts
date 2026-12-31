// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout } from "node:timers/promises";
import { Screen } from "../../../../test/guest/screen.ts";
import { has_descriptor, kill, process_status, run, settled, start } from "./helpers.ts";

/** How often irqtop has shown its table. */
const snapshots = (output: string) => output.match(/^irqtop \| total:/gm)?.length ?? 0;

test("flock and setsid start commands", async (t) => {
  const guest = await start(t);
  const status = async (...argv: string[]) => (await run(guest, argv)).status;

  await t.test("flock returns its command's output and status", async () => {
    assert.equal(await guest.text(["flock", "lock", "-c", "echo locked"]), "locked\n");
    assert.equal(await status("flock", "lock", "-c", "exit 7"), 7);
  });

  await t.test("flock keeps others out", { timeout: 20_000 }, async () => {
    const holder = new Screen(
      await guest.spawn(
        ["sh", "-ec", "exec 9>lock; flock -n 9; echo held; read _; exec 9>&-; echo freed; read _"],
        { cwd: "/tmp" },
      ),
    );
    await holder.expect(/held/);
    assert.equal(await status("flock", "-n", "lock", "-c", "true"), 1);
    const started = performance.now();
    assert.equal(await status("flock", "-w", "1", "lock", "-c", "true"), 1);
    const elapsed = performance.now() - started;
    assert.ok(elapsed >= 1000 && elapsed < 6000, `${elapsed} ms`);
    await holder.type("\n");
    await holder.expect(/freed/);
    assert.equal(await status("flock", "-n", "lock", "-c", "true"), 0);
    await holder.process.close();
  });

  await t.test("setsid --fork doesn't wait for its command", { timeout: 20_000 }, async () => {
    const child = await guest.spawn(["setsid", "--fork", "sh", "-c", "read line; echo $line"]);
    const screen = new Screen(child);
    assert.equal((await child.status).code, 0);
    await screen.type("still here\n");
    await screen.expect(/still here/);
  });

  await t.test("setsid returns its command's status", async () => {
    assert.equal(await status("setsid", "--fork", "--wait", "sh", "-c", "exit 7"), 7);
    // This one becomes the command, without a child.
    assert.equal(await status("setsid", "sh", "-c", "exit 7"), 7);
  });

  await t.test("setsid's command leads a new session", async () => {
    const show = 'read -r pid _ _ _ _ session _ </proc/self/stat; echo "$pid $session"';
    const ids = async (...prefix: string[]) =>
      (await guest.text([...prefix, "sh", "-c", show])).trim().split(" ");
    const [, old_session] = await ids();
    const [pid, session] = await ids("setsid", "--wait");
    assert.equal(session, pid);
    assert.notEqual(session, old_session);
  });
});

test("waitpid waits for processes that aren't its children", async (t) => {
  const guest = await start(t);
  const sleep = () => guest.spawn(["sleep", "60"]);
  /** Starts waitpid, and returns once it listens for the processes to end. */
  const wait = async (...args: string[]) => {
    const child = await guest.spawn(["waitpid", ...args]);
    const output = new Response(child.stdout).text();
    await has_descriptor(guest, child.pid, /^tfd:/m);
    await settled(guest, child.pid);
    return { child, output };
  };

  for (const options of [["-t", "2"], ["-t", "0"], []]) {
    await t.test(["waitpid", ...options].join(" "), { timeout: 20_000 }, async () => {
      const target = await sleep();
      const { child } = await wait(...options, String(target.pid));
      await target.kill();
      assert.equal((await child.status).code, 0);
    });
  }

  await t.test("it waits for several", { timeout: 20_000 }, async () => {
    const targets = [await sleep(), await sleep()];
    const pids = targets.map(({ pid }) => String(pid));
    const { child, output } = await wait("-v", "-c", "2", "-t", "3", ...pids);
    for (const target of targets) await target.kill();
    assert.equal((await child.status).code, 0);
    const lines = (await output).trim().split("\n");
    assert.deepEqual(lines.sort(), pids.map((pid) => `PID ${pid} finished`).sort());
  });

  await t.test("it stops waiting on time", async () => {
    const target = await sleep();
    const started = performance.now();
    const result = await run(guest, ["waitpid", "-v", "-t", ".5", String(target.pid)]);
    const elapsed = performance.now() - started;
    assert.deepEqual(result, { out: "Timeout expired\n", err: "", status: 3 });
    assert.ok(elapsed >= 450, `${elapsed} ms`);
    assert.equal((await process_status(guest, target.pid))?.state, "S");
    await target.close();
  });

  // Continuing it interrupts its system call.
  await t.test("time passes while it is stopped", { timeout: 20_000 }, async () => {
    const target = await sleep();
    const started = performance.now();
    const { child, output } = await wait("-v", "-t", "2", String(target.pid));
    await kill(guest, "STOP", child.pid);
    await setTimeout(2200);
    const continued = performance.now();
    await kill(guest, "CONT", child.pid);
    assert.equal((await child.status).code, 3);
    const ended = performance.now();
    assert.equal(await output, "Timeout expired\n");
    assert.ok(ended - started >= 1950, `${ended - started} ms`);
    assert.ok(ended - continued < 1600, `${ended - continued} ms after it continued`);
    assert.equal((await process_status(guest, target.pid))?.state, "S");
    await target.close();
  });
});

test("irqtop follows its timer and signals", async (t) => {
  const guest = await start(t);

  await t.test("it shows a table at each interval", { timeout: 20_000 }, async () => {
    const started = performance.now();
    // It also reads its input, which has to stay open.
    const child = await guest.spawn(["irqtop", "-b", "-c", "never", "-n", "2", "-d", ".1"]);
    const output = await new Response(child.stdout).text();
    assert.equal((await child.status).code, 0);
    const elapsed = performance.now() - started;
    assert.equal(snapshots(output), 2);
    assert.ok(elapsed >= 50 && elapsed < 1000, `${elapsed} ms`);
  });

  await t.test("it shows another after SIGWINCH, and ends on SIGTERM", async () => {
    const child = await guest.spawn(["irqtop", "-b", "-c", "never", "-d", "10"]);
    const output = new Response(child.stdout).text();
    await has_descriptor(guest, child.pid, /^sigmask:/m);
    await kill(guest, "WINCH", child.pid);
    await settled(guest, child.pid);
    const signalled = performance.now();
    await child.kill();
    assert.equal((await child.status).code, 0);
    const elapsed = performance.now() - signalled;
    assert.ok(elapsed < 1000, `${elapsed} ms`);
    assert.equal(snapshots(await output), 2);
  });
});
