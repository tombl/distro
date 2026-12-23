// SPDX-License-Identifier: MIT

import type { Guest } from "../guest/index.ts";
import type { Step } from "./build.ts";
import type { Exec } from "./value.ts";

/** The build stopped because the shell opened in place of its step has exited. */
export class ShellExit extends Error {
  readonly code: number;

  constructor(code: number) {
    super(`the build shell exited with status ${code}`);
    this.code = code;
  }
}

/** @internal An interactive shell in the machine a step runs in. */
export interface Shell {
  readonly when: "instead" | "on-error" | "after";
  /** The step for `instead` and `after`. It runs even if its output is cached. */
  readonly target?: Exec;
  /** Runs a shell set up like the step's command, and resolves to its exit status. */
  open(guest: Guest, step: Step, error?: Error): Promise<number>;
}

/** @internal A shell as one step sees it. */
export interface StepShell {
  readonly when: Shell["when"];
  /**
   * Opens the shell and waits for it to exit, failing the build with `error`
   * first if there is one. The step's signal ignores other failures
   * meanwhile. Rejects if the build has ended by the time the shell exits.
   */
  open(guest: Guest, error?: Error): Promise<void>;
}
