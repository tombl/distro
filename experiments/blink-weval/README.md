# Blink through weval

An experiment, not a package. It turns Blink's x86-64 interpreter into a
compiler: [weval](https://github.com/bytecodealliance/weval) evaluates the
interpreter's loop on a guest function that's already in memory, and what's
left is that function as wasm. The new functions are loaded into the same
running instance, so this works on code that was only found at run time.

`annotate.py` copies Blink's own integer handlers and changes 250 lines by
rule. `core.c` puts them in one loop and tells weval what's constant. Any other
instruction (SSE, x87, system calls) calls stock Blink, one at a time.

    BLINK=... LLVM=... SYSROOT=... WEVAL=... ./build.sh
    WEVAL=... node live.mjs          # interpret, specialise, load, run again
    WEVAL=... node live.mjs flat     # guest memory as one block, no page lookup

It needs weval with the `prepare` and `chunk` commands. Every answer is
compared with the interpreter's, except in `flat`, which only prints them and
leaves out `matmul` (SSE) and `vm`.

## Results

Milliseconds in Node, best of 24, on a busy machine. "Native" is the same C
built for Lowland. This table is from a single-threaded build and weval 0.5.2.

| function | native | Blink | weval | weval, lazy flags | and flat memory |
|---|---|---|---|---|---|
| crc32 | 2.04 | 104.3 | 11.0 | 10.6 | 3.96 |
| sieve | 2.05 | 305.4 | 32.3 | 19.4 | 13.4 |
| fib | 0.52 | 95.4 | 9.7 | 9.2 | 4.75 |
| isort | 0.66 | 278.6 | 18.4 | 11.3 | 6.23 |
| matmul | 0.52 | 105.1 | 66.9 | 70.2 | - |
| sha256 | 0.37 | 118.6 | 7.7 | 4.7 | 3.99 |
| vm | 0.71 | 144.1 | 134.4 | 44.2 | - |

A guest instruction becomes roughly 80-290 bytes of wasm, or 70-140 with flat
memory. Weval takes about 100 ms to start and 40-200 ms per function.

Weval can itself be wasm. Without Wizer, wasmtime and its cache it's 1.8 MB (486
KB gzipped), needs 1.1 to 1.3 times native's CPU time once V8 has compiled it,
and writes the same modules. The first run takes 0.6 to 1 s. It uses 76-140 MB
for one function, but 0.9 GB with the interpreter as `build.sh` makes it, whose
main function isn't optimised. This was tried in Node, not in a guest.

## What weval needs from the interpreter

- Everything it should see through must be inlined into the one function it
  evaluates, so tables of handlers become switches. A helper that's missed
  traps when it runs, because weval's registers don't exist outside.
- Guest registers, flags and the program counter live in weval's registers and
  are only written to `struct Machine` before stock code runs.
- Flags are worked out when they're read. Computing them eagerly costs up to 1.7x.
- An indirect jump needs its targets recorded first (at most 8), and leaves the
  compiled code for any other.
- The page lookup stays in the output of each memory access. It's the largest
  remaining cost.
- LLVM merges exits into the loop's head, and swaps constants for run-time
  values it has compared with them. Both undo the specialisation, so `LEAVE`
  and `Hide` prevent them.

Not handled: guest code that changes after it was compiled.
