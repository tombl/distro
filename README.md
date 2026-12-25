# What is on this branch

Start with `HANDOVER.md`.

- `scripts/`: my scripts. `kbuild.sh`, `suite2.sh` (Node suite), `chromium.sh`, `webkit.sh`, `irqmem2.mjs` (disks and memory), `forks.mjs` (time per command). Their first lines give the usage.
- `scripts/probes/`: never pushed before. `exec-creds.c` checks user ids after exec: 16 cases pass without linux#87, the rest need user namespaces. `bss-o2.c` shows that a new program's static memory is zero. `fold.c` tried to make Clang 22.1.8 drop a zero check, as it did in `copy-exec.c` at -O2, and didn't reproduce it. The likely cause is that `copy-exec.c` reads uninitialised `malloc()` memory; `volatile` reads fixed it.
- `results/`: raw logs. `uncommitted/`: the host code of the hang run's fix side, and the distro patch that builds musl without `sigaltstack()`.

