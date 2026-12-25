# Handover: linker script for the kernel

**Goal** (Tom, through Lowland): wasm-ld reads a minimal linker script, so the kernel drops `sections.pl`, `chosen.sections`, `init_sections()` and the per-cpu remap. The prototype did that at the bases below and is now behind `wasm`. Design and numbers: `docs/linker-script.md` on distro `docs/linker-script`.

## Branches (no PRs)

| Branch | Head | State on 25 December |
| --- | --- | --- |
| llvm-project `lld/linker-script` | 46cafd347398 | Final. On 4e2a1ee2c5e5, the LLVM that distro main pins. lld/test/wasm: 237 pass, 4 unsupported |
| linux `wasm-linker-script` | 8e7825910889 | On 1924d3a0aac8. **Conflicts with `wasm` in `arch/wasm/Makefile`**, since #123 (e5b03b48b608). `wasm` is now 2dc59bc784d3 |
| linux `ci/remove` | 6656b3bf0f7a | Merged as linux#172 on 25 December, 16:40 UTC, and deleted. The `ci` ruleset is gone too |
| distro `kernel/linker-script` | 5074fed86f31 | **Conflicts with main 2d78b2e in `boot.ts`**. Pins the old kernel |
| distro `docs/linker-script` | c0badfe0c17c | Figures predate #139 and #123 |
| llvm-project `backup/shared-script-lexer` | 02a43dbd2843 | The rejected shared lexer, kept for a possible upstream submission |

Deleted from llvm-project, both heads kept by that backup: `lld/wasm-linker-script` fb0e64af10ca4fe667210423494ae67dcf30ff70, `lld/wasm-linker-script-own-lexer` 02a43dbd28435186a971551868023b20e7fec1de.

Others' PRs: linux#120 (6a870a6bba96) and #122 (06cf8e15b453) are open drafts that **wait for this work**; don't change or close them. #111 (Linux 7.4) and #90 touch the same files. distro#588 (Clang 23) merged today.

## Decisions

- Tom: wasm-ld gets its own lexer; the kernel repo's CI goes away.
- Lowland: KALLSYMS stays off; branches only, no PRs; the two old lld branches may be deleted.
- Mine, not reviewed: no PROVIDE or ASSERT; text ranges are empty; the initramfs is linked in; `-r` then a final link, as upstream.

## Open

- The `ci` ruleset on linux `wasm` was open with Tom. #172 has since merged under his account, and GitHub lists no rulesets for the repository any more. Nothing is left to do unless he says otherwise.
- `flake.nix` in linux uses LLVM 19, whose wasm-ld has no `-T`, so `nix build` there breaks when the script lands. Nobody has decided whether to fix or drop it.

## Left, in order

1. Rebase `wasm-linker-script` on `wasm`. #123 now runs wasm-opt on `vmlinux.o`, which is a `-r` object here; it probably has to run on the final link's output instead. Untested.
2. Rebase `kernel/linker-script` on main: take the new `bus.validate()`, drop `sections` and `initramfs`.
3. Repeat boot, checks, sizes and speed. #139 (smallest size) and #123 changed the baseline, so the old comparison with #120 + #122 no longer holds.
4. After Tom's go: toolchain pin with this lld, then the linux PR and the distro pin PR back to back.
5. Redo the 7.4 port, which was never committed. `linker-script/notes/port-integration-linux-7.4.diff` is an early version for `integration/linux-7.4` 7577b284a9b8, from before the final-link rework. On 7.4 also skip `mksysmap` in `link-vmlinux.sh` for wasm-ld, because `scripts/kallsyms` reads only ELF.

## Commands

Everything is in `linker-script/`: `scripts/`, `results/`, `notes/`. Scripts hardcode `/home/user/...` paths and a wabt store path; adjust them. From a distro checkout, with the scripts in `.amp/in/orb-backup/`:

    .amp/in/orb-backup/lld.sh                                   # build lld and the lit tools
    /home/user/lld-build/bin/llvm-lit lld/test/wasm             # from llvm-project
    WASM_LD=/home/user/lld-bins/new/wasm-ld nix develop <clean distro checkout>#linux -c \
      .amp/in/orb-backup/kbuild.sh <linux checkout> <out dir> vmlinux.wasm
    node .amp/in/orb-backup/bench/all-node.mjs 15 15            # CPUS=1 for one CPU
    nix develop .#checks.x86_64-linux.browser-tests-check-chromium -c \
      node .amp/in/orb-backup/bench/all-chromium.mjs 11 15

The benchmarks need `/tmp/bench/bench.cpio` and `/tmp/bench/site/{base,merge,lds}`, each a built lowland package with its kernel. `lds` needs the host from `kernel/linker-script`. The measured `merge` kernel is linux `rebased/merge-data-segments` 82ce835d0d59. To run checks with a prebuilt kernel, apply `notes/prebuilt-kernel-package.diff`.

## Traps

- `make vmlinux` fails, because llvm-objcopy can't strip wasm; use `make vmlinux.wasm`. An `O=` build of the old kernel needs `sections.pl` symlinked into the output directory.
- Link every compared kernel with the same lld. Use a clean distro checkout for the dev shell.
- `nix flake check` filled a 64 GB disk; `scripts/rest.sh` runs checks one at a time. `formatting` failing with the prebuilt package is expected.
- Context switches on 2 CPUs are bimodal, about 15 or 50 µs. Compare on 1 CPU.
- `integration/linux-7.4` needs the host import `kernel.exec_cache_drop`.
