# Experimental: Linux virtual memory on one WebAssembly memory

**The experiment ended in December 2026.** It missed its target of 1.5x NOMMU time.
The [index](../experiments/README.md) says what was learned and how to resume.

**Status: experimental, not for release.** This branch switches the kernel,
musl and the JavaScript host to an MMU configuration together. NOMMU stays the
supported configuration on `main`. The MMU build is functionally complete
enough to run BusyBox, SQLite, GNU grep and a guest Clang toolchain, but warm
compute-heavy workloads are still much slower than NOMMU. See
[Performance](#performance) and [Limitations](#limitations).

## Design

### One machine memory, Linux owns user mappings

A machine has one shared wasm32 `WebAssembly.Memory`. Linux treats it as
physical RAM and owns everything in it: page cache, VMAs, anonymous memory,
copy-on-write and protection. User pointers stay 32-bit *virtual* addresses.
The kernel itself is linked for and runs on physical addresses.

The user address space ends at `0xffff0000`. An executable's original memory
minimum determines its initial anonymous mapping at address 0. In user code,
`memory.size` reports the virtual window, holes fault, and `memory.grow` is
rejected. This is a deliberate ABI change. A module that expects a private,
growable linear memory is not supported.

Page geometry stays at 64 KiB. A 16-byte PGD indexes up to four sparse 64 KiB
leaf tables. Empty entries point at an immutable zero page so a lookup can check
both levels with one branch. Page-table pages are freed through the generic RCU
gather path because Workers read them concurrently.

### Translation at load time

When an executable or published code enters the machine, the host validates the
linked Wasm module and rewrites it ([`mmu.ts`](../packages/kernel/src/mmu.ts))
before compiling it. Every memory instruction, bulk operation and active data
segment is lowered to go through the task's software TLB. Guest control flow and
non-memory instructions are left alone. No compiler pass or producer metadata
is required. Unsupported imports, additional memories, user growth and waits
outside initialization are rejected rather than run.

Each task has an 8 KiB TLB of 512 direct-mapped slots. Each slot holds a read
pair and a write pair of (virtual page tag, displacement). For an access with a
static offset of at most 4096 bytes the inline hit is:

```text
slot = tlb + ((va >> 12) & 0x1ff0) + (write ? 8 : 0)
if unlikely(unsigned(load32(slot) xor va) > 65536 - extent)
    return slow_access(va, offset, operands)
return original_op(va + load32(slot + 4), offset, operands)
```

A different page sets a high bit in the XOR, and an access that would cross a
page boundary also fails the comparison. The miss branch is marked unlikely
with the standard `metadata.code.branch_hint` section. Page-zero slots hold a
sentinel so a cleared entry cannot match address 0.

A read entry is installed only for a present, user-accessible, young PTE. A write
entry also requires write permission and the dirty bit. The slow path walks the
Linux page table atomically and, if the PTE does not grant access, calls into
Linux's ordinary `handle_mm_fault`. A refill always replaces the slot's
previous occupant. Split accesses resolve both pages first, and a fault on the
second page rechecks the first.

### Invalidation and progress

A CPU publishes its mm and an epoch before using translations and gives up
ownership before it takes locks or blocks. Restrictive changes (unmap,
`mprotect`, COW breaks, reclaim) publish a new generation, then wait for user
intervals that started under the old one to end before a frame is reused. The
waiter marks the exact owner word and is woken when the reader leaves user
mode. A timeout never grants permission.

Wasm cannot be preempted, so the rewriter inserts a shared per-instance
countdown at loop headers, calls and bounded straight-line intervals. By default
a Worker enters Linux every 4096 checkpoints to deliver signals and release
translations. This bounds work, not wall time: a Worker that the browser
suspends can still delay an invalidation on another CPU.

### The kernel stays direct

The kernel does not translate its own pointers. User access goes through arch
uaccess helpers, which find the page under its PTE lock and fix up faults after
dropping it. The consequence is that kernel virtual aliases (`vmap` of
scattered pages) are impossible. Generic code needs to know this:

- `mm/Kconfig` gains `ARCH_NO_KERNEL_VMAP` and a derived `KERNEL_VMAP`, so
  `CONFIG_MMU` no longer implies that kernel aliases work. SMP uses the
  contiguous per-CPU allocator.
- `mm/vmalloc.c` backs ordinary `vmalloc` with page-aligned contiguous memory and
  refuses real aliases, so a large `vmalloc` can fail under fragmentation.
- FUSE readdir and EROFS decompression use their existing contiguous or bounce
  paths when `KERNEL_VMAP` is unset. Without this, uncached virtiofs readdir and
  compressed EROFS mounts returned `ENOMEM`.

Kernel modules and virtually mapped stacks are outside this configuration.

### Executables, sharing and code publication

`exec` maps the image as ordinary VMAs: argument pages from `setup_arg_pages()`
and a private anonymous mapping for initial memory. Clone without `CLONE_VM`
uses Linux COW, and every clone reuses the parent's compiled module, so the host
never copies user memory. The host keeps a small cache of compiled modules,
keyed by exact executable bytes (at most four entries and 8 MiB of source), and
hands it to child Workers.

An executable may carry a `lowland.image` custom section listing page-aligned
file extents of its initial memory. Linux then maps those pages
`MAP_PRIVATE` from the executable instead of copying them at start-up. The
optional [packer](../scripts/pack-wasm-data.mjs) produces this layout from an
LLD-linked module. It is not yet used by any package.

`wasm_publish` (arch syscall 9) snapshots an executable mapping, transforms and
compiles it, and installs a typed export in the process's function table.
Remapping ordinary data never recompiles code. This is the building block for a
dynamic loader or JIT. It is not a dynamic linker.

### libc

musl goes back to upstream mallocng, `mmap` and file-backed mappings (including
the time zone database). Named semaphores use upstream's implementation over
`MAP_SHARED` files in `/dev/shm`, which replaces the old arch syscalls. Wasm
cannot rewrite an interrupted PC, so cancellation points pass
`__WASM_SYSCALL_CP` with the syscall number, and the cancel handler is marked
`SA_WASM_CANCEL`. Once that handler runs, Linux returns `-EINTR` from the marked
syscall instead of restarting it.

### Distribution changes

- `sqlite3` enables WAL and memory-mapped I/O. Its test checks real shared
  mappings, a concurrent commit and checkpoint integrity.
- GNU `grep` uses gnulib's Linux VMA lookup with the downward-growing stack.
  Alternate signal stacks remain unsupported.
- The guest agent and runner mount a tmpfs on `/dev/shm`.
- BusyBox keeps its forkless (NOMMU) applet configuration. General two-return
  `fork` from arbitrary Wasm is not implemented.

## Building and testing

The Linux and musl pins in `distro/by-name/{linux,musl}/package.nix` point at
the matching MMU commits in `tombl/linux` and `tombl/musl`, so the ordinary
flake builds the MMU system:

```sh
nix build .#basic-init.tests.{mmap,mmu-remap,mmu-signal,publish,named-semaphore}
nix build .#sqlite3.tests.shell
pnpm --filter=@lowland/kernel check
pnpm --filter=@lowland/kernel test
node --test scripts/pack-wasm-data.test.mjs
```

The guest tests cover anonymous zero-fill, file aliases, shared anonymous and
file memory across Workers, private clone divergence, `mprotect`, `MAP_FIXED`
remapping under a running writer on four CPUs, truncation `SIGBUS`, a
`SIGSEGV` handler that repairs its mapping, partial user copies, CPU-bound
`SIGALRM`, shared futexes, named semaphores including cancellation of a
sleeping waiter, exec boundaries and code publication. The host tests cover
the rewriter, including TLB collisions, page-zero and top-of-window edges,
COW invalidation and branch-hint placement.

To work on Linux or musl alongside this tree, override `src` as described in
[contributing](../contributing.md#working-on-dependencies). `linux` also takes `headerHash`, which must
match the UAPI headers of the overriding tree.

## Performance

[`scripts/bench-busybox.js`](../scripts/bench-busybox.js) boots a machine,
keeps BusyBox alive in the guest, and times whole commands from before
`posix_spawn` to `waitpid` with a guest timer
([`bench-busybox.c`](../scripts/bench-busybox.c)). Each output is verified after
timing. It can also run in Playwright browsers (`--browser`) and time SQLite,
GNU grep, ripgrep and Clang workloads. Its header lists the options.
[`bench-pagewalk.js`](../scripts/bench-pagewalk.js) times a dependent pointer
chain across chosen page strides. Build each timer with the SDK that matches
the host under test, and compare builds over alternating independent boots.

Indicative Node 26 results on one x86-64 Linux host with one vCPU, three boots
of three warmups and ten timed launches. Medians in milliseconds:

| Command | NOMMU | MMU |
| --- | ---: | ---: |
| `grep -Fc`, 64 MiB | 274 | 641 |
| `wc -l`, 64 MiB | 159 | 258 |
| `sort`, 1 MiB | 44 | 72 |
| `gunzip`, 1 MiB output | 21 | 25 |
| `sh -c 'grep \| wc'`, 1 MiB | 75 | 77 |

The two columns come from separate sessions and different libc builds of the
same BusyBox source. For a warm, cached executable, `posix_spawn` returns in
about the same time in both configurations. The gap is in running code: almost every lookup hits, but each hit still executes a shift,
mask, tag load, compare, branch and displacement load and add. Hardware
counters show roughly three times as many instructions retired per input byte
for grep.

With the guest Clang toolchain, a warm `clang -fsyntax-only` of the SQLite
amalgamation took about 2.4× NOMMU time in Chromium and 4–4.7× in Firefox and
Linux WebKit. A warm `-O2` compile took about 2.5× in Node. These measurements
used a benchmark-only compiler setup that is not included here. Cold launch of a
very large executable also pays for transforming and compiling it. This is the
main obstacle to shipping the MMU.

Experiments that share one check across several accesses to the same base
removed up to a quarter of the compiler's static checks. They cut the warm
syntax check by about 5% in Node and 20% in Firefox, did not consistently
speed up a parallel zlib build, and are not on this branch.

## Limitations

- Not ready to replace NOMMU. Warm compute-heavy work took up to about 2.5×
  NOMMU time in Node and up to 4.7× in other engines. Firefox and WebKit suffer more than V8 from
  the larger code.
- One trust domain. The transformer and host paths have not been audited for
  hostile modules, and isolation between tenants must not rely on them.
- Progress is cooperative. A Worker that the browser suspends can delay
  `munmap` or `mprotect` on other CPUs. The remap and signal tests use ordinary
  scheduling and do not prove the invalidation protocol under every
  interleaving.
- No kernel virtual aliases, modules or vmapped stacks. A large `vmalloc` needs
  contiguous memory. Two DMA remap helpers still reference `vmap`.
- No general `fork` from arbitrary Wasm, dynamic linker, `dlopen`, swap,
  `sigaltstack`, or user `memory.grow`.
- The single shared memory must hold RAM, the kernel, page tables and the page
  cache within the browser's per-memory limit.
- The image cache is small and lasts as long as one process lineage. It cannot
  keep a large compiler between unrelated launches.
- Measured only on x86-64 Linux hosts. Linux WebKit says nothing about Safari
  on Apple silicon.
