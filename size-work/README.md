# Kernel size work, 25 December 2026

Scripts and raw results behind tombl/linux#121, #123, #125, #126, #127 and #139, which are all merged. **distro's half is on the branch `backup/size-pin-half`.** This folder is a backup and shouldn't be merged.

The scripts have paths of the machine they ran on (`/home/user/workspace/repo`, `/tmp/k`, `/tmp/b`, `/tmp/f`). Change those first. They expect a tombl/linux checkout with local branches in `.amp/in/wt-linux`, and a distro checkout named by `DISTRO`.

## Sizes

On `wasm` 396bee589df8, in bytes:

| | Raw | gzip -9 | brotli -11 |
|---|---|---|---|
| `wasm` | 5,620,786 | 1,909,104 | 1,525,605 |
| #127 | 5,558,219 | 1,908,292 | 1,525,948 |
| #139 | 5,321,441 | 1,848,658 | 1,491,285 |
| All six, with distro's half | 4,007,292 | 1,538,284 | 1,269,063 |

The last kernel passed the browser suite in Chromium, Firefox and WebKit. `results/sizes-and-tests.txt` has the rest. Its kernel names are local branches: `own-*` is one PR, `x-six*` is all six. The same name was rebuilt on newer bases, so check the order of the lines.

## Scripts

- `build-kernels.sh branch...` builds kernels with distro's recipe.
- `test-kernel.sh kernel check...` runs distro's checks on a built kernel. `ALL` runs the 91 Node checks.
- `size.sh kernel...` prints raw, gzip and brotli sizes.
- `missing-tool.sh name branch` builds with `CONFIG_WASM_OPT=y` and no `wasm-opt`.
- `flags.sh branch...` shows the `-O` level that three files get.
- `sections.mjs kernel...` compares section sizes with those of the first kernel.
- `config-written.py` adds the host half of tombl/linux#165 to a distro checkout, which the boot measurement of the input drivers needed.

## Measurements

| Folder | Measures | Raw results |
|---|---|---|
| `bench/` | system calls, pipes, starting programs, files and memory, in Node | `results/syscalls.tsv`: 6 rounds on `wasm` be70ec941bbf. `syscalls-first.tsv` is an earlier, uneven run that also has the 4 KB page kernels |
| `boot/` | boot time with the device drivers for graphics, input, USB and Bluetooth | `results/boot.jsonl`, 60 boots of each kernel, in Node and Chromium. `boot-first.jsonl` is an earlier run of 40 |
| `files/` | creating 20,000 files with and without `-Oz` | `results/files.tsv`: 60 pairs on `wasm` 396bee589df8. `stats.py` prints medians, intervals and p-values |

The columns of the `.tsv` files are kernel, round, measurement, value and, except in `files.tsv`, unit.

## Ideas that weren't used

`patches/` has the version of #139 that changes only `arch/wasm/Makefile`. It builds the same kernel, but relies on a variable internal to kbuild.

The ports of #120 and #122 are on tombl/linux `rebased/merge-data-segments`, and the 4 KB page work is on `rebased/4k-pages` and `rebased/large-folios`. No test suite has run on those three branches.
