# MMU and fork experiments: closed December 2026

These experiments asked whether Lowland could run ordinary Linux programs that need `mmap` and `fork`.
NOMMU stays the supported configuration. Nothing here is built, tested or shipped by the flake.

The kernel and libc halves are the `lowland/mmu-review` branches of tombl/linux and tombl/musl.
The code on this branch pins both.

## What was learned

**The MMU works, but its checks cost too much.** Shared mappings, copy-on-write, `mprotect`, signals on faults and
file mappings all run on Linux's own page tables. The guest tests pass under Node, and the remapping, signal and
compiler workloads also ran in Chromium, Firefox and WebKit. The target was at most 1.5x NOMMU time. Medians in
milliseconds, warm:

| Workload | Engine | NOMMU | MMU | Ratio |
|---|---|---:|---:|---:|
| `clang -fsyntax-only sqlite3.i` | Chromium | 431 | 1,042 | 2.42x |
| same | Firefox | 574 | 2,670 | 4.65x |
| same | WebKit (Linux) | 422 | 1,711 | 4.06x |
| same, with the best check sharing tried | Node | 429 | 962 | 2.24x |
| same, with the best check sharing tried | Firefox | 566 | 2,188 | 3.87x |

- Nearly every lookup hits. The time goes into the extra instructions of each hit, three to four times as many in total.
  Firefox and WebKit also stall much more on instruction fetch.
- Sharing checks inside a function has a ceiling. A generous trace analysis found that at most 39.5% of Clang's checks
  could go.
- Warm process start is not where the time goes: spawn takes about 60 ms on both.

**The MMU's advantage in process-heavy work came from the NOMMU host, not from paging.** NOMMU used a second worker for
exec after a private clone, and copied the parent's memory. With the host changes up to #425, NOMMU completes every Node
workload measured faster than the MMU except forking a 40 MiB parent, where copy-on-write wins (18 ms against 23 ms).

**`fork()` does not need the MMU.** A post-link tool unwinds the stack with Wasm exceptions, only when a fork happens.
Upstream bash and git run on it with their clone patches removed, and no kernel, host or compiler change. Warm cost is
mostly 0-4% more instructions. The first run of git costs 26-96% more, because engines process the resume copies.

## Where things are

| Topic | Read | Numbers and code |
|---|---|---|
| MMU design and limits | [docs/mmu.md](../docs/mmu.md) | this branch |
| All MMU measurements | [docs/mmu-measurements.md](../docs/mmu-measurements.md) | [compiler](../docs/mmu-compiler.md) |
| Sharing checks at load time | [docs/mmu-optimizer.md](../docs/mmu-optimizer.md) | [regions](mmu/compiler/regions/README.md), [loops](mmu/compiler/loops/README.md), [SSA](mmu/compiler/ssa/README.md), [ceiling](mmu/compiler/address-sources/README.md) |
| Engine behaviour | [host contracts](mmu/engines/host.md) | [guards](mmu/engines/guards/README.md), [speculation](mmu/engines/poison/README.md), [hints](mmu/models/hints/README.md) |
| Why processes started faster | [mmu-spawn](mmu-spawn/README.md) | [tables](mmu-spawn/TABLES.md), raw rows in `mmu-spawn/results` |
| fork by unwinding | [fork](fork/README.md) | [results](fork/RESULTS.md), raw rows in `fork/bench/out` |

## Picking it up again

- **MMU:** cheaper checks inside a function will not reach 1.5x. A new attempt needs a different idea, such as passing
  translations between functions or letting only programs that need paging pay for it. Neither was tried.
- **fork:** load the resume copies only when a process first forks. This needs a host change. Also open: wall-clock
  times on an idle machine, `fork()` inside a signal handler, and `fork()` while another thread runs, which the kernel
  refuses by design.

## Reading these files

The notes were written during the work, so some describe steps that were later replaced. `docs/mmu.md` is current.
Scripts keep the paths of the machine they ran on (`/home/me/lowland-mmu`, `/var/tmp/...`) and need their inputs
rebuilt. Notes also link to raw captures, charts and binaries that were too large to keep here, so those links are dead.
