# Why process-heavy work was faster on the MMU kernel than on stock NOMMU (2026-12-22)

Local investigation. No branch, PR or existing tree was changed. Full tables: [TABLES.md](TABLES.md).

## Answer

- Stock starts a second worker for the exec of a private clone (`copy` worker, then `exec` successor). The MMU kernel
  execs in place. That second worker is most of the gap. Stock's eager copy of the parent's memory is the rest.
- NOMMU with the perf stack through distro#425 is faster than the MMU on every Node workload here except forking a
  40 MiB parent.
- The remaining MMU mechanism is copy-on-write: clone returns in about 0.2 ms at any parent size. NOMMU copies first.
  General copy-on-write needs write faults, so NOMMU can only avoid or shrink the copy: posix_spawn from ash
  (distro#285), skipping zero pages (distro#300), and reusing memories above #425's 32 MiB limit.

## Arms

| Arm | Build |
|---|---|
| stock | `ccstock`, the stock host of the MMU docs, kernel d3200c36. Older than distro#409's base; not today's main |
| mmu | `ccv5`, lowland/mmu host v5 with the heap adapter for stock-ABI binaries, kernel 47dd46e4 |
| mmun | same host, MMU-ABI BusyBox |
| p409, p418-p421 | distro#409 and the stack up to that PR; source identical to the pushed heads |
| p425 | perf thread's `fix1` build. Has the final size rule; built just before cc5b825 was committed, not rebuilt from it |
| p425ash | p425 + the BusyBox of distro#285 |
| p425sparse | p425 + a prototype COPY that skips zero pages (`builds/p425sparse`) |
| mmu-succ, mmu-copy, mmu-both | MMU host with stock's second worker, eager copy, or both added back (`bin/addback.py`) |
| *-trace | per-worker phase marks (`bin/trace.py`, `bin/phases.mjs`) |
| *-cc | four vCPUs with guest clang, for the real `zlib ./configure --static` (`z1`) |

All arms run the same stock-ABI nop, timer and clang; BusyBox is the same except in mmun and p425ash.
`configure` is a BusyBox utility loop (286 processes), not zlib. `ret` rows are the time until clone or spawn returns.

## Validity

- Reported: laptop (Ryzen 7 7730U, Node 26.15.0, CPUs 0-7), on AC power, cores under 10% busy before and after each boot.
- `results/c-size-ac` is the part of `c-size` that ended before the laptop was unplugged at 21:35:50.
- Not used for absolute times: `c-size` after that, `c-spawn`, `c-macro` (battery), and workstation runs after 19:52 (CPU contention).
- `results/node-spawn` (workstation, load 5-14) agrees in order. Its `+32M` rows are invalid: the compiler removed the ballast.
- `results/node-ballast` (workstation) has working ballast but ran at load 11-14.
- `mmun` failed in `b-spawn` (its image was not copied). Its valid data is in `results/node-spawn`.

## Not run

`bin/q4.sh`: stock with its image cache accepting BusyBox (tests the Firefox `true` gap), and #285 in browsers.
Also untimed: `builds/cnt64` (#425 with a 64 MiB spare limit), WebKit, and #300's own branch.

## Rerun

Needs an idle machine on AC power. The bundle, images included, is in the same path on the laptop.

```sh
cd /var/tmp/2026-12-22-mmu-spawn
bin/q-laptop.sh          # Node: traces, spawn, add-back controls, macros, zlib configure (~27 min)
bin/q-browser.sh          # Chromium, then Firefox (~31 min)
bin/q3.sh; bin/q4.sh      # size sweep and sparse copy; follow-ups not yet run
node bin/table.mjs results/b-spawn/raw.jsonl
node bin/phases.mjs results/b-trace-*.jsonl
```

These overwrite `results/<tag>/meta.json` and append to `raw.jsonl`, so move old results first. On a shared machine set
`LOCK=/var/tmp/lowland-perf-prs/bench-0-7.lock`; it is held per boot. To rebuild: `bin/mkguest.py guest`, then the SDK's
`wasm32-unknown-linux-musl-cc -O2 guest/spawn.c -o build/wasm32/ubench`, `bin/addback.py`, `bin/trace.py`, and
`bin/arms.py name=builddir:like ...`. The per-boot memory reuse counts come from arms `cnt` and `cnt64` (`logs/cnt*.err`).
