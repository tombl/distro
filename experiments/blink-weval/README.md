# Blink through weval

An experiment, not a package. It turns Blink's x86-64 interpreter into a
compiler while an x86 program runs in it.
[weval](https://github.com/bytecodealliance/weval) evaluates the interpreter's
loop on guest code that's already in memory, and what's left is that code as
wasm. `tmap()` loads it into the running process.

Whole programs work: unmodified Alpine BusyBox applets, in a guest, give the
same answers as native ones and run 3 to 12 times as fast as in Blink alone.

- `annotate.py` copies Blink's own integer handlers and changes 254 lines by
  rule.
- `core.c` puts them in one loop and tells weval what's constant. Any other
  instruction (SSE, x87, division) calls stock Blink, one at a time.
- `jit.c` takes the place of Blink's main loop. It counts calls and backward
  jumps, finds the code around the hot ones, asks weval for it, and loads it.
- `run.mjs` boots the guest. Weval runs on the host, and they exchange files in
  a shared directory.

`build.sh` and `run.mjs` say what they need. It takes a kernel with `tmap()`
(#591) and weval with the `prepare` and `chunk` commands (#655, #656).

    SHARE=/tmp/new node run.mjs sha256:blink:2 sha256:on:4

## Results

Milliseconds in Node with 2 CPUs, best run each, on a very busy 24-thread
machine, so expect a third either way. A second round with the variants taking
turns, under twice the load, gave 16x, 10x, 8x, 4x and 3x for sha256sum, md5sum,
grep, sort and gzip. sha256 and md5 read 10 MB. The others
read 20,000 lines (1.1 MB), and the loop counts to 60,000 in ash. "First run"
starts with nothing compiled. "Compiled before" finds the code of an earlier
run. "Ours" is our own BusyBox, compiled to wasm.

| | native | ours in a guest | Blink | first run | compiled before | faster than Blink | in compiled code |
|---|---|---|---|---|---|---|---|
| sha256sum | 48 | 105 | 9,929 | 1,627 | 852 | 12x | 99.7% |
| md5sum | 14 | 70 | 2,433 | 1,030 | 236 | 10x | 97.7% |
| awk, counting words | 192 | 262 | 65,905 | 8,378 | 6,353 | 10x | 97.8% |
| grep -E | 27 | 98 | 7,653 | 5,676 | 961 | 8x | 97.4% |
| sort | 47 | 655 | 7,495 | 3,814 | 1,310 | 6x | 93.3% |
| ash loop | 105 | 227 | 42,817 | 17,399 | 7,389 | 6x | 97.6% |
| gzip | 39 | 259 | 3,519 | 3,372 | 1,307 | 3x | 83.6% |

The last column is the share of all x86 instructions that ran in compiled code.
The rest were interpreted before their code was compiled, or are ones that
`core.c` leaves to stock Blink.

- A program that runs for less than about 2 seconds in Blink gains nothing the
  first time: weval needs 0.7 to 8 s for a program's hot code.
- Compiling happens only after 2 million interpreted instructions, at most 4
  times, while the program waits. gzip spends 25 million interpreted
  instructions between its first and second time.
- Code with many small functions gains less. Each call and return copies all
  registers to `struct Machine` and back: 31 million times in awk, 19 million
  in the loop.
- The page lookup stays in the output of each memory access. With guest memory
  as one block, small functions were 1.2 to 2.7 times as fast (4b9f6e95a).

## What weval needs from the interpreter

- Everything it should see through must be inlined into the one function it
  evaluates, so tables of handlers become switches. A helper that's missed
  traps when it runs, because weval's registers don't exist outside.
- Guest registers, flags and the program counter live in weval's registers and
  are only written to `struct Machine` before stock code runs. Every read has to
  go there too: Blink's `lock` instructions read a register with a plain atomic
  load, which gave an old value until a rule in `annotate.py` caught it.
- Flags are worked out when they're read. Computing them eagerly costs up to 1.7x.
- An indirect jump needs its targets recorded first (at most 8), and leaves the
  compiled code for any other.
- LLVM merges exits into the loop's head, and swaps constants for run-time
  values it has compared with them. Both undo the specialisation, so `LEAVE`
  and `Hide` prevent them.
- Weval finds its entry points by export name. The linker made for `tmap()`
  (tombl/llvm-project#7 and #8) drops a static program's exports, so
  `exports.py` puts them back.
- Weval overflows its default stack on md5's one long function, so `run.mjs`
  gives it 256 MB. It still refuses one function of `grep`, which stays
  interpreted.

## What's missing for real use

- Guest code that changes after it was compiled keeps running the old version.
  So do addresses that `munmap()` and `mmap()` reuse.
- Only single-threaded programs that don't fork have run. The tables in `jit.c`
  have no locks.
- SSE.
- Weval in the guest. It works as wasm in Node, 486 KB gzipped, but needs 76 MB
  to 0.9 GB.
- No browser has run this.
