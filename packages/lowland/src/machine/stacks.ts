// SPDX-License-Identifier: MIT

/*
 * A cpu's worker runs all the threads bound to the cpu, each on a wasm stack of
 * its own, by JavaScript Promise Integration. The kernel schedules them: it says
 * which thread the cpu runs next, and this only switches to that thread's stack.
 * See __switch_to() in the kernel's arch/wasm/kernel/process.c.
 */

import type { Imports, Instance } from "./wasm.ts";

// TypeScript's own declarations lack these.
const { Suspending, promising } = WebAssembly as {
  Suspending?: new (f: (thread: number) => Promise<void> | void) => (thread: number) => void;
  promising?: (f: Function) => (arg: number) => Promise<unknown>;
};

/** Whether the engine can switch wasm stacks. */
export const stack_switching = Suspending !== undefined && promising !== undefined;

export function stack_imports(
  get_instance: () => Instance,
  /** Takes the error a stack ended with. Returns whether only its thread ended. */
  thread_ended: (error: unknown) => boolean,
): Pick<Imports["kernel"], "start_stack" | "switch_stack"> {
  // How to resume each suspended thread.
  const suspended = new Map<number, () => void>();

  function start(entry: Function, arg: number): void {
    promising!(entry)(arg).catch((error: unknown) => {
      if (thread_ended(error)) run(get_instance().exports.next_thread());
    });
  }

  function run(thread: number): void {
    const resume = suspended.get(thread);
    if (!resume) return start(get_instance().exports.start_thread, thread);
    suspended.delete(thread);
    resume();
  }

  return {
    start_stack: (fn, arg) =>
      start(get_instance().exports.__indirect_function_table.get(fn >>> 0)!, arg),
    switch_stack: Suspending
      ? new Suspending((thread) => {
          const next = get_instance().exports.next_thread();
          if (next === thread) return;
          return new Promise<void>((resolve) => {
            suspended.set(thread, resolve);
            // This stack suspends first.
            queueMicrotask(() => run(next));
          });
        })
      : () => {
          throw new Error("this engine cannot switch wasm stacks");
        },
  };
}
