// The test result protocol. The guest's PID 1 (test-init.c) runs the test,
// sends its wait status to the host on STATUS_PORT, and powers the machine
// off. The host combines that status with how the machine stopped, so a test
// failure, a kernel panic, a timeout and a harness error stay distinct.

/** Must match STATUS_PORT in test-init.c. */
export const STATUS_PORT = 7357;

/** run-test.js's exit status for each outcome. 124 matches timeout(1). */
export const EXIT_STATUS = Object.freeze({
  pass: 0,
  fail: 1,
  panic: 2,
  error: 3,
  timeout: 124,
});

export class LineDecoder {
  #buffer = "";
  #decoder = new TextDecoder();

  write(chunk) {
    this.#buffer += this.#decoder.decode(chunk, { stream: true });
    return this.#lines(false);
  }

  close() {
    this.#buffer += this.#decoder.decode();
    return this.#lines(true);
  }

  #lines(flush) {
    const lines = [];
    for (;;) {
      const newline = this.#buffer.indexOf("\n");
      if (newline < 0) break;
      lines.push(this.#buffer.slice(0, newline).replace(/\r$/, ""));
      this.#buffer = this.#buffer.slice(newline + 1);
    }
    if (flush && this.#buffer !== "") {
      lines.push(this.#buffer.replace(/\r$/, ""));
      this.#buffer = "";
    }
    return lines;
  }
}

/**
 * Parses the status line test-init sends: "exit <n>", "signal <n>", or
 * "error <what> <errno>" when it could not run the test. Anything else is
 * undefined.
 */
export function parseStatus(line) {
  const match = /^(exit|signal) (\d+)$/.exec(line);
  if (match) {
    const value = Number(match[2]);
    if (match[1] === "exit" && value <= 255) return { exit: value };
    if (match[1] === "signal" && value >= 1 && value < 128) return { signal: value };
    return undefined;
  }
  const error = /^error (\w+) (\d+)$/.exec(line);
  if (error) return { error: `test-init could not ${error[1]} the test (errno ${error[2]})` };
  return undefined;
}

/** Reads one status line from a connection's chunks. */
export async function readStatus(chunks) {
  const decoder = new LineDecoder();
  const lines = [];
  for await (const chunk of chunks) lines.push(...decoder.write(chunk));
  lines.push(...decoder.close());
  if (lines.length !== 1) {
    return { error: `test-init sent ${lines.length} status lines instead of one` };
  }
  return parseStatus(lines[0]) ?? { error: `test-init sent a malformed status: ${lines[0]}` };
}

/**
 * Decides a test's outcome.
 *
 * `status` is what test-init reported, if anything. `stop` is how the machine
 * stopped: "poweroff", "panic", "timeout", or `{ error }` when the machine or
 * the harness itself failed.
 */
export function decide(status, stop) {
  if (stop === "panic") return { outcome: "panic", reason: "kernel panic" };
  if (stop === "timeout") {
    if (status) {
      return { outcome: "error", reason: "the machine did not power off after the test exited" };
    }
    return { outcome: "timeout", reason: "the test did not finish in time" };
  }
  if (stop !== "poweroff") return { outcome: "error", reason: String(stop.error) };
  if (!status) {
    return { outcome: "error", reason: "the machine powered off without reporting a test status" };
  }
  if (status.error) return { outcome: "error", reason: status.error };
  if (status.signal) {
    return { outcome: "fail", reason: `the test was killed by signal ${status.signal}` };
  }
  if (status.exit !== 0)
    return { outcome: "fail", reason: `the test exited with status ${status.exit}` };
  return { outcome: "pass" };
}
