import assert from "node:assert/strict";
import test from "node:test";
import { EXIT_STATUS, LineDecoder, decide, parseStatus, readStatus } from "./protocol.js";

const encoder = new TextEncoder();

async function* chunked(...parts) {
  for (const part of parts) yield encoder.encode(part);
}

test("decodes lines split across arbitrary chunks", () => {
  const decoder = new LineDecoder();
  const lines = [
    ...decoder.write(encoder.encode("booting\n::kernel-")),
    ...decoder.write(encoder.encode("memory::ready\r")),
    ...decoder.write(encoder.encode("\n")),
  ];

  assert.deepEqual(lines, ["booting", "::kernel-memory::ready"]);
});

test("reads a status split across arbitrary chunks", async () => {
  assert.deepEqual(await readStatus(chunked("ex", "it 0\r", "\n")), { exit: 0 });
  assert.deepEqual(await readStatus(chunked("signal 9")), { signal: 9 });
});

test("keeps the test's exit status as the failure explanation", () => {
  assert.deepEqual(decide({ exit: 3 }, "poweroff"), {
    outcome: "fail",
    reason: "the test exited with status 3",
  });
  assert.deepEqual(decide({ signal: 11 }, "poweroff"), {
    outcome: "fail",
    reason: "the test was killed by signal 11",
  });
  assert.deepEqual(decide({ exit: 0 }, "poweroff"), { outcome: "pass" });
});

test("rejects malformed statuses", async () => {
  assert.equal(parseStatus("prefix exit 0"), undefined);
  assert.equal(parseStatus("exit 0 suffix"), undefined);
  assert.equal(parseStatus("exit 256"), undefined);
  assert.equal(parseStatus("signal 0"), undefined);
  assert.equal(parseStatus("exit -1"), undefined);
  assert.equal((await readStatus(chunked("exit 0\nexit 1\n"))).error.includes("2 status"), true);
  assert.equal((await readStatus(chunked(""))).error.includes("0 status"), true);
  assert.match((await readStatus(chunked("passed\n"))).error, /malformed status: passed/);
});

test("keeps a test failure, a panic, a timeout and a harness error apart", () => {
  const outcome = (status, stop) => decide(status, stop).outcome;

  assert.equal(outcome({ exit: 1 }, "poweroff"), "fail");
  assert.equal(outcome(undefined, "panic"), "panic");
  // A panic while powering off after a passing test is still a panic.
  assert.equal(outcome({ exit: 0 }, "panic"), "panic");
  assert.equal(outcome(undefined, "timeout"), "timeout");
  assert.equal(outcome({ exit: 0 }, "timeout"), "error");
  assert.equal(outcome(undefined, "poweroff"), "error");
  assert.equal(outcome(parseStatus("error spawn 2"), "poweroff"), "error");
  assert.equal(outcome({ exit: 0 }, { error: "worker crashed" }), "error");

  const statuses = new Set(
    ["pass", "fail", "panic", "timeout", "error"].map((name) => EXIT_STATUS[name]),
  );
  assert.equal(statuses.size, 5);
});
