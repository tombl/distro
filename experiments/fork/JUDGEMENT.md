# Can fork() be finished end to end? (written 2026-12-22, before building)

**Yes, attempt it for bash and git.** The hard part is one self-contained post-link tool. Musl changes are small.
Kernel, host and compiler stay as they are. Performance is the open question, not feasibility.

## Design
1. Musl's `_Fork` calls an import `lowland.fork`. Upstream `fork()`, atfork handlers and lock handling are used unchanged.
2. A post-link tool finds every function that may be on the stack at a fork (reverse call graph; indirect calls by type).
3. Hot copy: such functions run inside `try_table`. Before each may-fork call a local records the call's number, and operand-stack
   values under the call live in locals. Only a fork throws. The landing pad saves the locals below the C stack pointer
   and rethrows. Nothing else runs on the normal path.
4. Cold copy: one extra version of each function that can start at any recorded call, by dispatching at each nesting level.
5. `_start` catches the exception, calls the existing `clone(fn)` without CLONE_VM, and rebuilds the stack in both processes by
   calling the cold copies, outermost first. Rebuilding real frames keeps setjmp, C++ exceptions and later forks working.

## What is hard
- Entering the middle of nested blocks, loops and try_table with typed operands. Solved by keeping operands in locals in the cold copy.
- Soundness: a frame missed by the call graph would vanish. The tool must over-approximate, and the runtime should check.
- catch_all cleanups would swallow the fork exception; each needs a fork clause in front.
- fork inside a signal handler, or below any JS/kernel frame, cannot unwind. It must fail with an error, never half-work.
- fork from a pthread needs the same catch at the thread's entry.
- setjmp ids are stack addresses (to be confirmed), so they should survive the copy.

## What could still rule it out
- Hot-path cost: wrappers can block inlining, keep dead locals alive and add code. Code size, i-cache misses and real workloads decide.
- Indirect calls by type mark about half of bash and git. Better analysis may be needed.
- Memory is copied on each fork (no copy-on-write).

## Stop conditions
Fall back to the wrapper-only test if the tool needs kernel or compiler changes, or if a real program needs per-program exceptions to be correct.
