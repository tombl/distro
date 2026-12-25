# Ruby: what's left

Delete this file when the package is done.

**State:** the recipe and a partial `patches/wasm.patch` for Ruby 4.0.10. Nothing
has been compiled for wasm, there are no tests, and no native baseline was run.

## The blocker: garbage collection

Ruby finds live objects by scanning the C stack. In wasm, a value can be only in a
local or on the operand stack, where a scan can't see it, so Ruby would free
objects that are in use. A build that starts and passes small tests doesn't show
that this is solved: test with `GC.stress = true`.

This is from reading the code, not from a run:

- Ruby's WASI build scans locals with Asyncify (`rb_wasm_scan_locals`), and its
  Emscripten build uses Emscripten's own scan. Neither is available here.
- Binaryen's `--spill-pointers` writes locals to the stack in memory before each
  call, but misses values on the operand stack.
- So it needs a post-link pass of our own that also spills those, or a pass in
  Clang. Do this first: the rest is of no use without it.

## The patch

- Keeps Asyncify's setjmp, main and scan code for WASI only (`__wasi__`).
- Starts programs with clone(CLONE_VM | CLONE_VFORK) on a separate stack. `fork`,
  `popen("-")` and `Process.daemon` raise NotImplementedError.
- Fiber stacks and IO::Buffer use posix_memalign(). Mapping a file raises.
- Takes the main thread's stack from the linker's symbols.
- The recipe selects Ruby's pthread coroutines for fibers.

## To do

1. Solve the garbage collection.
2. Check the files that still name mmap(): `shape.c` and `gc/default/default.c`
   test `HAVE_MMAP`; `addr2line.c`, `prism_compile.c` and `prism/util/pm_string.c`
   haven't been checked.
3. Build with `--with-baseruby=no`, and look for indirect calls through another
   function type: those trap.
4. Add tests: the language, processes, fibers, threads, and a real gem. Then run
   Ruby's own core tests against native.
5. psych needs libyaml, and fiddle needs libffi (which has a recipe on
   `programs/tools-and-libraries`). Neither is in the recipe.
