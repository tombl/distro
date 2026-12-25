// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import type { ChildProcess } from "../../src/guest/index.ts";

/**
 * Drives a terminal process like a user at a keyboard: everything written to
 * stdout accumulates in `output`, and `expect` waits for a pattern to appear
 * after what earlier expectations consumed.
 */
export class Screen {
  output = "";
  #consumed = 0;
  #changed = Promise.withResolvers<void>();
  readonly #input: WritableStreamDefaultWriter<Uint8Array>;
  readonly ended: Promise<void>;
  readonly process: ChildProcess;

  constructor(process: ChildProcess) {
    this.process = process;
    this.#input = process.stdin.getWriter();
    const decoder = new TextDecoder();
    this.ended = process.stdout.pipeTo(
      new WritableStream({
        write: (chunk) => {
          this.output += decoder.decode(chunk, { stream: true });
          this.#changed.resolve();
          this.#changed = Promise.withResolvers();
        },
      }),
    );
  }

  async type(text: string) {
    await this.#input.write(new TextEncoder().encode(text));
  }

  async expect(pattern: RegExp, timeout = 20_000): Promise<RegExpExecArray> {
    const deadline = Date.now() + timeout;
    for (;;) {
      const match = pattern.exec(this.output.slice(this.#consumed));
      if (match) {
        this.#consumed += match.index + match[0].length;
        return match;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        assert.fail(`expected ${pattern} in ${JSON.stringify(this.output.slice(this.#consumed))}`);
      }
      // A timer left running would keep the test process alive.
      const { promise, resolve } = Promise.withResolvers<void>();
      const timer = setTimeout(resolve, remaining);
      await Promise.race([this.#changed.promise, promise]);
      clearTimeout(timer);
    }
  }
}
