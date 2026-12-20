import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { LineDecoder, parseResult } from "./protocol.ts";

const encoder = new TextEncoder();

test("decodes records split across arbitrary chunks", () => {
  const decoder = new LineDecoder();
  const lines = [
    ...decoder.write(encoder.encode("booting\n::vm-")),
    ...decoder.write(encoder.encode("test::pass\r")),
    ...decoder.write(encoder.encode("\n")),
  ];

  assert.deepEqual(lines, ["booting", "::vm-test::pass"]);
  assert.deepEqual(parseResult(lines[1]!), { passed: true });
});

test("preserves a guest failure explanation", () => {
  assert.deepEqual(parseResult("::vm-test::fail: getcwd returned /"), {
    passed: false,
    reason: "getcwd returned /",
  });
});

test("ignores marker-like workload output", () => {
  assert.equal(parseResult("prefix ::vm-test::pass"), undefined);
  assert.equal(parseResult("::vm-test::failure"), undefined);
});

for (const crash of [true, false]) {
  test(`reports a ${crash ? "crash" : "poweroff"} after the console ends without a marker`, () => {
    const child = spawnSync(
      process.execPath,
      ["run-test.ts", "exiting-machine.ts", "protocol.ts"],
      {
        cwd: import.meta.dirname,
        env: { ...process.env, GUEST_CRASH: crash ? "1" : "" },
        encoding: "utf8",
        timeout: 10_000,
      },
    );
    assert.equal(child.status, 1, child.stderr);
    assert.match(child.stderr, crash ? /device teardown failed/ : /poweroff.*before reporting/);
  });
}
