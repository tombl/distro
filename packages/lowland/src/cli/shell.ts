// SPDX-License-Identifier: MIT

import type { BuildOptions } from "../build/build.ts";
import { CommandFailure } from "../build/executor.ts";
import type { Shell } from "../build/shell.ts";
import type { Artifact, Exec } from "../build/value.ts";
import { Package } from "../pkgs/lib/pkg.ts";
import { attach, window_size } from "./run.ts";
import { EXIT_FAILURE, UsageError } from "./usage.ts";

export { ShellExit } from "../build/shell.ts";

/** The one step that makes a command, a package or a selection from either. */
function target_step(artifact: Artifact): Exec {
  if (artifact instanceof Package) return target_step(artifact.output);
  const { source } = artifact;
  if (source.kind === "exec") return source;
  if (source.kind === "select") return target_step(source.tree);
  throw new UsageError(`--shell instead and after need a package or command, not a ${source.kind}`);
}

/**
 * Build options that open a shell on the host's terminal, in the machine of
 * a step: in place of `target`'s command, after it finishes, or when any
 * step fails. `suspend` stops other output to the terminal, and returns a
 * function that resumes it. With `instead`, the build always rejects, with
 * a `ShellExit` once the shell has run.
 */
export function shellOptions(
  when: Shell["when"],
  target: Artifact,
  suspend: () => () => void,
  streamed = false,
): Omit<BuildOptions, "store"> {
  const { stdin: input, stdout: output } = process;
  if (!input.isTTY || !output.isTTY)
    throw new UsageError("--shell needs stdin and stdout to be a terminal");
  return {
    shell: {
      when,
      target: when === "on-error" ? undefined : target_step(target),
      async open(guest, step, error) {
        const resume = suspend();
        try {
          if (error) {
            const message =
              streamed && error instanceof CommandFailure ? error.summary : error.message;
            process.stderr.write(message.trimEnd() + "\n");
          }
          const terminal = { input, output };
          const child = await guest.spawn(["/bin/sh"], {
            cwd: step.cwd,
            env: { TERM: "xterm", ...Object.fromEntries(step.env) },
            clearEnv: true,
            terminal: window_size(terminal),
          });
          // A shell can shut down the guest under its own terminal. Treat
          // losing the terminal like a nonzero shell exit. Only "instead"
          // uses that status, since the other modes have a build result.
          try {
            return await attach(child, terminal);
          } catch (cause) {
            process.stderr.write(
              `lowland build: shell: ${cause instanceof Error ? cause.message : cause}\n`,
            );
            return EXIT_FAILURE;
          }
        } finally {
          resume();
        }
      },
    },
  };
}
