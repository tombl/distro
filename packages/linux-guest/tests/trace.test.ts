import assert from "node:assert/strict";
import test from "node:test";
import { bootMachine, consoleDevice, entropyDevice, TraceEvent } from "@lowland/kernel";
import { guestAgent } from "../src/index.ts";
import { root_device } from "./assets.ts";
import { closed_input, console_output } from "./helpers.ts";

const COPY = 2;
const EXEC = 3;
// asm-generic syscall numbers
const EXECVE = 221;
const EXIT_GROUP = 94;

async function boot(trace: boolean) {
  const agent = guestAgent();
  const machine = await bootMachine({
    cpus: 1,
    trace,
    plugins: [
      root_device(),
      agent,
      consoleDevice(closed_input(), console_output()),
      entropyDevice(),
    ],
  });
  return { agent, machine };
}

test("trace times a fork and exec stage by stage", async () => {
  const { agent, machine } = await boot(true);
  try {
    // ash forks for cat (a COPY clone), which execs into a successor worker.
    const child = await agent.exec(["sh", "-c", "cat </dev/null; echo done"]);
    assert.deepEqual(await child.status, { success: true, code: 0, signal: null });

    assert(machine.trace);
    const records = machine.trace();
    const of = (id: number) => records.filter((record) => record[2] === id);
    const time = (id: number, event: number, a?: number) =>
      of(id).find((record) => record[1] === event && (a === undefined || record[3] === a))?.[0];

    // The exec successor of a COPY clone, and that clone.
    const exec = records.find(
      (record) =>
        record[1] === TraceEvent.SpawnRequest &&
        record[3] === EXEC &&
        records.some(
          (parent) =>
            parent[1] === TraceEvent.SpawnRequest && parent[2] === record[4] && parent[3] === COPY,
        ),
    );
    assert(exec, "no exec successor of a COPY clone in the trace");
    const successor = exec[2]!;
    const clone = exec[4]!;

    const in_order = (id: number, stages: [number, number?][]) => {
      let previous = -Infinity;
      for (const [event, a] of stages) {
        const t = time(id, event, a);
        assert(t !== undefined, `worker ${id} has no event ${event}/${a}`);
        assert(t >= previous, `worker ${id}: event ${event}/${a} out of order`);
        previous = t;
      }
    };
    in_order(clone, [
      [TraceEvent.SpawnRequest],
      [TraceEvent.MainReceived],
      [TraceEvent.MainNewWorker, 0],
      [TraceEvent.MainNewWorker, 1],
      [TraceEvent.WorkerEval],
      [TraceEvent.InitReceived, COPY],
      [TraceEvent.UserContext, 0],
      [TraceEvent.UserContext, 1],
      [TraceEvent.KernelInstance, 0],
      [TraceEvent.KernelInstance, 1],
      [TraceEvent.UserInstance, 0],
      [TraceEvent.UserInstance, 1],
      [TraceEvent.Reported],
      [TraceEvent.Run],
      [TraceEvent.UserCall],
      [TraceEvent.Syscall, EXECVE],
      [TraceEvent.CompileBegin],
      [TraceEvent.Compile, 0],
      [TraceEvent.Compile, 1],
      [TraceEvent.ExecHandoff],
      [TraceEvent.Halt],
    ]);
    in_order(successor, [
      [TraceEvent.SpawnRequest],
      [TraceEvent.InitReceived, EXEC],
      [TraceEvent.UserContext, 0],
      [TraceEvent.UserContext, 1],
      [TraceEvent.Reported],
      [TraceEvent.HandoffWait, 0],
      [TraceEvent.HandoffWait, 1],
      [TraceEvent.Run],
      [TraceEvent.UserCall],
      [TraceEvent.Syscall, EXIT_GROUP],
      [TraceEvent.Halt],
    ]);
    // The successor is spawned during the clone's execve and runs after it.
    assert(time(successor, TraceEvent.SpawnRequest)! > time(clone, TraceEvent.Compile, 1)!);
    assert(time(successor, TraceEvent.Run)! >= time(clone, TraceEvent.ExecHandoff)!);
    // Every syscall that returned was recorded on its way out too.
    const returns = records.filter((record) => record[1] === TraceEvent.Syscall && record[4] === 1);
    assert(returns.length > 0);
  } finally {
    machine.close();
    await machine.closed;
  }
});

test("trace is off by default", async () => {
  const { agent, machine } = await boot(false);
  try {
    const child = await agent.exec(["true"]);
    assert.deepEqual(await child.status, { success: true, code: 0, signal: null });
    assert.equal(machine.trace, undefined);
  } finally {
    machine.close();
    await machine.closed;
  }
});
