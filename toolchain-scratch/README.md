# Compiler, Rust and musl work: scripts, test programs and raw results

Saved on 2026-12-25 from a machine that has been deleted. Nothing here is meant to be merged. The open pull requests and their order are in `toolchain-notes.md` on `backup/rust-1.100`.

- `scripts/`: benchmark and test scripts, scratch C programs, and the pull request descriptions as I sent them. Paths such as `/home/user/workspace/distro-maps` name the setups below. `588-todo.md` is a running log, and later entries replace earlier ones.
- `setups/`: the uncommitted changes of the five scratch checkouts, as patches. Each names the commit it applies to. Two of them also had a copy of musl in `distro/by-name/musl/src`: `distro-maps` had musl eceff12d8256, and `distro-lite-fix` had musl bdf2677a with the final `lite_malloc.c` of 7bd15e9d0b57.
- `logs/`: raw output. Files over 200 kB are compressed.

| Result | Raw data |
| --- | --- |
| malloc speed, bcb4bba1 against eceff12d (tombl/musl#21) | `logs/all.log` (8 rounds, 12 rows), `logs/confirm2.log` (24 rounds, 2 rows); `base` is the old version, `maps` the new one |
| Earlier malloc rounds on 3dc7911c | `scripts/maps/bench1.log`, `scripts/maps/round.log`, `logs/mapsbench*.log` |
| `__simple_malloc` before and after (tombl/musl#33) | `logs/lite2b.log`; `old`, `first` (66a1411f) and `new` (7bd15e9d) |
| Speed of `main` against tombl/distro#588 | `logs/speed-main-9c96aed.log`, `logs/speed-588-3047b24.log`; medians in `scripts/speed-rows.md` |
| Package sizes for #588 | `logs/sizes.log` |
| Local check run of #588 at 3047b24 | `logs/588-all.log`, one `logs/588c-<check>.log` each |

`logs/588c-formatting.log` shows a failure: oxlint ran out of memory on that 4 GB machine. CI passed the same check. The two speed logs end in a failure of the `xz` row, on both versions alike, because BusyBox's `xz` was picked; the rows before it are valid.
