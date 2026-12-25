# Checked page spans for unmodified BusyBox

**Discard after measuring.** The LLVM pass and its trusted lowering are an
upper-bound experiment only. Keep both out of the product. The desired
implementation accepts general Wasm directly, with no LLVM dependency or
guest-controlled privileged markers. The whole-command timings and input
images provide a target for that work.

This experiment runs outside the distro build. It asks how much
of a command's MMU overhead can be removed by proving the bounds of ordinary
C loops. It runs direct and translated Wasm under two real Lowland kernels
on Node. A separate component test deliberately puts the same compiled
functions in layouts that are hard to reproduce under Linux.

## Reproduce

Use a Linux host with Python 3, Node 26, GNU cpio, cksum, WABT, Git, GNU
make, a native C/C++ compiler and the Lowland LLVM 22 toolchain. Its
`bin` directory must have `opt`, `llvm-config` and `llvm-ar`, and its
headers must match `opt`. Have compatible direct and MMU SDKs and built
kernel packages available. Each package root contains `dist/index.js`,
`vmlinux.wasm` and the dependencies for running it. The MMU package also
contains `dist/mmu.js`. The BusyBox Git checkout must have pinned commit
`7a7adb6ed098b58e52256902d2de54c03d9fa962`. Its working files are ignored.

Run from the distro root. Use paths to the two SDK compiler executables
and a new empty directory outside the checkout.

```sh
taskset -c "$CPUS" python3 experimental/span/run.py \
    --work "$WORK" --busybox "$BUSYBOX_REPO" --llvm "$LLVM_BIN" \
    --direct-cc "$DIRECT_CC" --mmu-cc "$MMU_CC" \
    --direct-host "$DIRECT_KERNEL" --mmu-host "$MMU_KERNEL"
```

- Use `--host-cc` and `--host-cxx` if `cc` and `clang++` point at a cross
  compiler. Pass `--skip-asm` on non-x86 hosts or Node builds without the
  V8 disassembler. The assembly measurement is independent of timed runs.
- Use `--boots 1 --warmup 1 --samples 2` for a smoke test. Use `--reuse`
  for subsequent runs with the same source, SDKs and work directory. It
  rebuilds the pass, optimized objects and post-link result and replaces
  the output files. The reference build and timer are reused.
- Defaults match a host built with `{inline:true,tlb:true}` and sparse
  Linux page tables. Set `--options '{"flat":true}'` for a host built with
  that configuration. Options must match the host's actual image loader.
  A different layout needs a matching `--probe path/to/probe.wat` and
  equivalent synthetic mappings in `check.mjs`.
- The work directory holds `coverage.txt`, the LLVM IR and linked modules,
  `times/*.json` with warmups, raw observations and SHA-256 hashes,
  `summary.txt` and `crc-*.txt` disassembly. No package or compiler in the
  source checkout is modified.

## What is compared

All three arms use the same BusyBox C sources and distro applet config,
including its compile-time NOMMU process conventions. This choice keeps
applet behavior fixed when changing the kernel. The runner extracts the
config settings from the package definition and applies no source patches.
The wrapper saves optimized IR before unrolling. A second optimization
stage builds all objects, allowing the backend to unroll. The direct
control relinks these objects with the direct libc. The MMU control uses
the MMU libc. The span version changes the eligible IR in the latter build.
All builds skip wasm-opt so the post-link experiment can retain symbol names.

The timer measures monotonic time from posix_spawn through waitpid,
including Worker startup, exec and writing output to ramfs. The executable
and files are warm. After every command it checks exit status and compares
the entire output outside the timed region. Commands rotate within a boot
and arm order rotates across boots. Each arm gets three fresh 1-vCPU boots,
three discarded warmups and eleven timed samples per command per boot.
Reported P50 and P90 are nearest ranks over all 33 samples. These numbers
exclude the offline LLVM pass, WAT round trip and cold compilation.
The measurements cover 16 MiB logs for cksum, crc32 and wc, decompression
of the same log for gunzip, and 1 MiB of shuffled rows for base64.

## Reference run

Node 26.15.0, V8 14.6.202.34-node.58, Intel i9-12900KS, pinned to logical
CPUs 8,10,12,14. The direct kernel SHA-256 starts with `d3200c363bd89eb5`.
The two MMU arms used `c8f9258492b3b1fd` with sparse Linux PTEs, an 8 KiB
per-task direct-mapped TLB and inline checks. Each cell gives P50 / P90 /
maximum in ms. Ratios compare medians.

| Command | Direct | MMU | MMU + experimental spans | Spans / direct |
| --- | --- | --- | --- | --- |
| cksum | 55.060 / 56.745 / 71.270 | 86.820 / 88.195 / 90.105 | 57.550 / 58.685 / 60.965 | 1.045× |
| crc32 | 52.095 / 53.540 / 57.055 | 84.000 / 85.775 / 86.275 | 57.210 / 58.335 / 59.805 | 1.098× |
| gunzip | 47.185 / 49.180 / 51.250 | 84.250 / 85.515 / 85.965 | 56.350 / 59.010 / 59.745 | 1.194× |
| base64 | 18.420 / 20.430 / 21.320 | 19.145 / 20.120 / 22.355 | 18.135 / 20.380 / 24.935 | 0.985× |
| wc | 48.015 / 51.105 / 53.520 | 69.115 / 70.320 / 71.680 | 69.665 / 71.435 / 73.345 | 1.451× |
| true | 13.015 / 16.225 / 17.120 | 13.455 / 14.040 / 17.475 | 13.850 / 14.245 / 14.890 | 1.064× |

Seven linked functions changed after inspecting 548 compilation units in
28 archives. The pass found both CRC kernels and the base64 encoder. It
missed the getc loop in wc. These results leave handler cost, code size
and coverage as real limitations. They say little about cold startup or
other browser engines.

V8's TurboFan disassembly for `crc32_block_endian0` lists 43 instructions
for the four-byte direct loop, 150 for the two-byte MMU loop including
cold arms, and 54 for the four-byte span loop. The whole functions grew
from 268 to 752 and 2828 instruction bytes respectively. These are static
interval counts between loop header and backedge. Calls to out-of-line
helpers and the actual frequency of cold branches are excluded.

A separate component test exposed a placement cliff. It ran that linked
CRC function over 131103 bytes sixteen times, with synthetic PTEs, mock
polls, five warmups and 41 timed samples per case. The source began at
`0x3ffffffe`. Moving a 1024-byte table from `0x80070000` to `0x8007fe00`
forced the span path to fall back and raised its median from 4.06 ms to
7.79 ms. Moving that split table to `0x8000fe00` also made the stream
and table compete for direct-mapped TLB slots. This raised the span
median to 21.73 ms, and the ordinary MMU median from 7.83 ms to 20.12 ms.
The real command samples above did not exercise this adversarial layout.

For follow-up tests on a Wasm-only transformer, reuse the ordinary
`access` executable and `timer` from the work directory. Write the actual
new transform output to `access.wasm` for hash reporting. Run the following
from that directory using an absolute kernel package path.

```sh
node "$DISTRO/experimental/span/boot.mjs" "$MMU_KERNEL" access 3 11 > results.json
```

The JSON includes the three warmups. Discard those for each command.

## Scope of the proof

1. `Span.cpp` scans linked archives using loop structure and known integer
   bits, with no applet names in its eligibility logic. It requires
   wasm32, loop-simplify and LCSSA. Eligible functions have at most 512 IR
   instructions. Calls, stack allocas, volatile or atomic operations, EH,
   indirect branches and control flow that can cycle outside recognized
   loop headers are excluded. Only innermost loops with one exiting latch
   are cloned.
2. Memory operations must be byte reads/writes or i32 reads. Forward
   pointer induction variables have constant strides. Every stream access
   is within one stride. Read-only lookup tables have an invariant base
   and a provable byte extent from the scaled indices. The loop trip count
   and physical placement need no assumptions.
3. Each chunk starts with a poll and a fresh, side-effect-free permission
   probe per base. `sparse.wat` reads Linux's two-level page tables directly.
   The task TLB serves ordinary accesses. Probes never refill or enter the
   kernel. `probe.wat` implements the equivalent flat lookup. Both require
   the complete window on one page, a readable or writable leaf and the
   appropriate young and dirty bits. Zero means unavailable. A successful
   probe returns the physical address of that virtual base. No PFNs enter
   the cached module.
4. A fast chunk ends at the earliest original exit, page edge or 4096 bytes
   of progress per stream. Virtual operands and loop state survive. Only
   the final memory operands receive displacements. A failed check runs
   up to 64 original iterations with ordinary fault handling before trying
   again. This also handles an index table crossing a page, a partial tail,
   or a not-yet-resident page. The fallback preserves conditional accesses
   and fault order. Page placement can still affect performance through
   this fallback.
5. `markers.c` provides trap-only placeholders. The post-link tool first
   applies the normal MMU transformer, then lowers the compiler-generated
   markers and removes generic polling inside approved functions. It checks
   for unexpected calls and frame globals. The pass supplies polls at each
   chunk and every other loop header, so no fast translation crosses a
   signal or a fault. The kernel must keep frames alive until the next
   quiescent point. The bound concerns guest work, not wall-clock time.

The exact-byte substitution in a private host package trusts this
toolchain and its own immutable executable. Marker names are not a proof
for arbitrary input. WAT is for inspecting code generation. A production
implementation needs a trusted compiler boundary or a verified binary
pattern, and should lower in the binary transformer. Further candidates
include widening the accepted load/store types and applying the pass
to libc. An opaque call like getc in wc inhibits the optimization. Extending
it to such loops requires explicit proof that slow paths discard physical
addresses before callbacks and faults.

`check.mjs` runs a test-only export of the generated CRC and base64
functions against synthetic metadata. It crosses a page-directory boundary
on unrelated frames, changes a mapping at a poll and poisons the old frame.
It exercises an empty input, split lookup tables, a simulated first-write
fault, page-crossing writes, tails and canaries. This deterministic check
is independent of the real Linux command measurements.
