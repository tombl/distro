# fork by unwinding: results

22 December 2026. "Today" is the bash and git ports with clone patches, "fork" is upstream code after `forkify`.
Both ran on the host of #425 with one guest CPU. Numbers are user-mode hardware counters on performance cores of a
Core i9-12900KS. The machine was busy, so **wall-clock time is unmeasured**: an idle machine never became available.

## Size

| | bash, today -> fork | git, today -> fork |
|---|---|---|
| wasm file | 1.48 -> 3.34 MB | 4.15 -> 10.65 MB |
| compressed (zstd) | 0.51 -> 0.79 MB | 1.38 -> 2.39 MB |
| V8 machine code on the normal path (approx.) | 4.04 -> 4.25 MB (+5%) | 13.20 -> 14.09 MB (+7%) |
| V8 machine code off the normal path | 0.55 -> 1.87 MB | 1.61 -> 6.54 MB |
| resume copies, if all compiled | 0 -> 8.7 MB | 0 -> 36.3 MB |

Machine code was only measured in V8.

## Warm runs

Averages of two runs per build. Rows marked * are single runs.

| Engine | Workload | Instructions | Cycles | L1i misses |
|---|---|---|---|---|
| Node | bash script, no forks * | +0.5% | -3.8% | +2.5% |
| Node | git log -p | -0.5% | -1.3% | -0.2% |
| Node | git blame | +1.7% | +2.8% | +3.4% |
| Node | git grep | +1.1% | +3.2% | +2.1% |
| Node | git fsck | +3.8% | +6.7% | +3.8% |
| Node | git repack * | +0.5% | -1.5% | +0.2% |
| Chromium | bash script | -0.3% | +1.7% | +0.3% |
| Chromium | git log -p | +4.3% | +7.4% | +1.9% |
| Firefox | bash script | +0.2% | +5.7% (noisy) | +38% |
| Firefox | git log -p | +0.3% | -2.8% | +4.6% |
| WebKit | bash script | +0.9% | +15% (noisy) | +13% (noisy) |
| WebKit | git log -p | +2.9% | +6.0% | +1.5% |
| Node | zlib configure in bash | -14.5% | -21% | -7% |
| Node | bash, 200 commands | -2.3% | -11% | +5% |
| Node | 20 git commits | +45% | +30% | +17% |
| Node | same, `maintenance.autoDetach=false` | +4.2% | +1.6% | -10% |

- Repeated baselines moved cycles by up to 10% in most rows and by 20-30% in the noisy ones. Instructions are steadier.
- Most of the +45% is upstream git forking for background maintenance, which today's port compiles out.

## First runs

Extra instructions, median of three:

| | Node | Chromium | Firefox | WebKit |
|---|---|---|---|---|
| bash script | +5% | +5% | +1% | +16% |
| git log -p | +34% | +26% | +96% | +72% |
| git status x5 | +15% | +27% | +78% | +39% |

One WebKit `git status` baseline run failed, so that median has fewer runs. In a separate `git log -p` test, leaving
out the resume copies changed Firefox from +96% to +15%, Node from +31% to +15%, Chromium from +28% to +11% and WebKit
from +31% to -6%.

## Checks

Five stress programs passed in Node, Chromium, Firefox and WebKit. The bash VM tests (smoke, repo-script, interactive)
and git VM tests (workflow, packing, remote) passed. Configure, command substitution, pipes, repack, commit and clone
completed in all three browsers.

## Files

- `build-support/`: the tool (`forkify`) and musl's fork sources. Copy it to `distro/build-support/fork`, then
  `git apply experiments/fork/ports.patch` to switch bash and git over. Use it with the NOMMU kernel and musl of `main`
  at f8eadf29d.
- `build-support/libfork.a`: the four C files, compiled with `-O2 -std=c99 -D_XOPEN_SOURCE=700` against musl's internal
  headers with `-include fork-wasm.h`.
- `t/`: stress tests. `bench/`: workloads, runners and raw rows. `scope/`: the count of port patches that exist because
  of missing fork or mmap.
