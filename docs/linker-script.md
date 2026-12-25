# A linker script for the kernel

wasm-ld can read a linker script with 722 new lines, and the kernel then links and
boots with upstream's `vmlinux.lds.h` unedited. `sections.pl`, `sections.json`,
wasm2wat, `chosen.sections`, `init_sections()` and the per-cpu remap are gone, on
7.1.5 and on Linux 7.4.

It is smaller than #120 and #122 together and equally fast. In distro, 156 of 157
checks pass with it, including the guest suite in Node and the browser suites in
Chromium, Firefox and WebKit. The other, `formatting`, failed only on the scratch
package that supplied the prebuilt kernel, and passes on the branch itself. The
kernel was prebuilt because no toolchain with this wasm-ld is pinned yet.

This is a prototype on branches in three repositories. Tom has decided that
wasm-ld gets its own lexer, and that the kernel repository's CI goes away.

| Repository | Branch | What it holds |
| --- | --- | --- |
| tombl/llvm-project | `lld/linker-script` | Script support with its own lexer, on `wasm-linux-23` |
| tombl/linux | `wasm-linker-script` | The script, on `wasm` 1924d3a0aac8 |
| tombl/linux | `ci/remove` | The removal of the CI workflow, on `wasm` |
| tombl/distro | `kernel/linker-script` | The host without section addresses |

## Lexer: our own, 90 lines, with ELF left alone

The first report proposed moving ELF's lexer to `lld/Common`. That was based on
an estimate that a private lexer costs 60 lines. We have now written both, and
the comparison favours the private one.

| | Move ELF's lexer | Copy it | Write our own |
| --- | --- | --- | --- |
| New lines in `lld/wasm` | 0 | 361 | 90 |
| Lines moved | 361 | 0 | 0 |
| Lines changed in `lld/ELF` and `lld/Common` | 28 added, 26 removed | 0 | 0 |
| Conflicts carrying it from LLVM 20 to 23 | 2 of 3 updates | none | none |
| Upstream's lexer fixes | arrive by themselves | ported by hand | do not apply |

All counts come from code. With the private lexer, every script test passes,
including the 14 for syntax errors, and the kernel comes out byte for byte the
same. It loses one thing: error messages give the file and line, but no longer
quote the source line.

The move is compiled and tested. With ELF put back into the build, for x86 and
AArch64, 1,454 of `lld/test/ELF`'s 2,043 tests pass, including 285 for linker
scripts. None fail. The other 589 need targets we did not build.

### What the move costs at each LLVM update

We made the same move on LLVM 20's branch point and carried it forward with
`git cherry-pick`, as an update of the fork would.

| Update | Upstream commits to the lexer | Result |
| --- | --- | --- |
| 20 to 21 | `5c3c0a8cec92`, `19f00c057058` | Conflicts in 2 files, both in include lists |
| 21 to 22 | `16be2c055508` | Clean |
| 22 to 23 | `2855525c4a1f` | Conflicts in 3 files. Upstream rewrote how `INCLUDE` works |
| 23.1.8 to main on 25 December | `b5564b5c0dc6` | Clean, and it brings in a crash fix |

Upstream changed the two lexer files 19 times in the last two years, and 4 times
since LLVM 20. A copy would never conflict, but we would have to notice and port
fixes such as `b5564b5c0dc6` ourselves.

### What upstream has said

Nobody has proposed linker scripts for wasm-ld, or sharing the lexer or parser.
We searched the llvm-project issues and pull requests for `wasm-ld "linker
script"`, `ScriptLexer`, `ScriptParser wasm` and the `lld:wasm` label, the
history of `lld/`, and LLVM Discourse. What comes closest:

- [lld's design notes](https://lld.llvm.org/NewLLD.html) say the linkers "share
  the same design but share very little code", and that sharing is worth it only
  when the benefit exceeds the cost.
- Scripts for Mach-O were asked about twice. In
  [2021](https://discourse.llvm.org/t/feedback-on-feature-and-status-of-lld-linker-script-support/59342/7)
  an ELF maintainer said the parser "could be borrowed" but is "one small piece
  of the puzzle". In
  [2022](https://discourse.llvm.org/t/mach-o-gnu-linker-script-support/62972)
  lld's maintainer hoped to avoid adding scripts there.
- The [2024 RFC](https://discourse.llvm.org/t/rfc-improve-linker-script-handing-in-lld/80866)
  and [issue 99920](https://github.com/llvm/llvm-project/issues/99920) plan to
  rework ELF's parser and lexer. Neither mentions other linkers.
- One move like this has happened:
  [#117514](https://github.com/llvm/llvm-project/pull/117514) took section
  ordering from Mach-O to `lld/Common` so ELF could use it.

### The strongest case against moving it

Our fork deletes ELF from the build (`461f5e199cf9`), so we would edit files we
neither compile nor test. A wrong conflict resolution in `lld/ELF` would go
unnoticed. In return we save 90 lines that never conflict. The move makes sense
only as part of an upstream submission, where a second lexer would draw
questions, and it can still be done then.

## Parser: written fresh, 191 lines

The parser is not shared. ELF's has 1,954 lines, 262 of which use ELF sections,
symbols, memory regions, program headers or symbol versions, and it creates ELF
output sections while it parses.

Ours is 191 lines of `LinkerScript.cpp`, counted from code. The rest of that
file and its header, 350 lines, places the data. With the hooks in the driver,
the writer, the garbage collector and the lexer, `lld/wasm` grows by 722 lines,
plus 475 lines of tests.

It accepts `SECTIONS`, output sections with `AT()` and `ALIGN()`, assignments,
`.`, `ALIGN`, `ADDR`, `KEEP`, `SORT`, `SORT_BY_NAME`, `SORT_BY_ALIGNMENT`,
`/DISCARD/` and `+ - <<`. Everything else is a link error, and so is data that no
rule places. `PROVIDE` and `ASSERT` are not in it, because the kernel's script
does not use them after preprocessing.

Without `-T`, wasm-ld's output is unchanged. We ran every link in its test suite
with and without the change: all 394 that write a file match, except the one that
asks for a random build ID.

## vmlinux.wasm now comes from the ordinary final link

`vmlinux.o` is upstream's `-r` link again, with no branch of ours in
`Makefile.vmlinux_o`. `link-vmlinux.sh` does the final link with the script and
writes `System.map`, and `vmlinux.wasm` is a copy of its output,
`vmlinux.unstripped`.

This needs wasm-ld to accept three options that change nothing for wasm:
`--start-group` and `--end-group`, which tombl/llvm-project#9 already adds, and
`-z noexecstack`.

**The extra link costs about 0.17 s, and the build is still faster than today's.**
`make vmlinux.wasm` with everything compiled up to `vmlinux.a`, on 8 cores:

| Kernel | Median of 9 | Range |
| --- | --- | --- |
| `wasm` | 2.50 s | 2.28 to 4.93 s |
| #120 + #122 | 2.26 s | 2.08 to 2.50 s |
| Linker script | 1.84 s | 1.75 to 1.90 s |

The `-r` link alone takes 171 ms (156 to 224), the final link 157 ms (130 to
208).

| wasm-ld special case | Result | Why |
| --- | --- | --- |
| `Makefile.vmlinux_o`, link without `-r` | Gone | `wasm-ld -r` links the whole kernel. The memory flags moved to `LDFLAGS_vmlinux`, because `-r` rejects them |
| `link-vmlinux.sh`, link without a script | Gone | |
| `link-vmlinux.sh`, no `System.map` | Gone on 7.1, **stays on 7.4** | 7.1 uses `nm`. From 7.4, `scripts/kallsyms` reads the ELF file itself |
| `Makefile`, no `--build-id` and `-z noexecstack` | Gone | It adds a 21-byte build ID |
| `Makefile`, skip `scripts/mod` | Stays | modpost only reads ELF, and its build fails on a wasm object ("not ELF"). Without modules it has nothing to do |
| `init/Kconfig`, no `KALLSYMS` | Stays | See below |

**The strip step in `Makefile.vmlinux` does not work on wasm.** llvm-objcopy
rejects both `--set-section-flags` and `--strip-unneeded-symbol`. Extracting
`.modinfo` exits successfully but writes an empty wasm module, since data
sections are not wasm sections. The step has nothing to remove here, because the
script discards `.modinfo`, so `vmlinux.wasm` is taken from the file before it.
`make vmlinux`, as opposed to `make vmlinux.wasm`, still fails.

## KALLSYMS: possible, but the final link alone does not enable it

Functions still have no addresses after a real final link. What the kernel sees
in a function pointer is a table index, and `llvm-nm` prints offsets into the
code section instead. `scripts/kallsyms` also drops every symbol outside
`_stext` to `_etext`, which is empty here.

Table indexes would work: they run from 1 to 4,867 and do not move when data is
added. It takes a symbol list made from the function table, and `_stext` and
`_etext` set to that range. On 7.4, `scripts/kallsyms` would need to read wasm as
well.

| Symbols | Uncompressed | gzip | Brotli |
| --- | --- | --- | --- |
| The 4,867 functions in the table | 83,351 | 47,868 | 40,801 |
| All 14,751 functions | 265,547 | 145,630 | 123,739 |

That excludes the kernel's lookup code. The first row would let `%ps` name
callbacks. It would not improve stack traces, where the engine already supplies
names, and return addresses are always 0 on wasm.

## Size

All three kernels are linked by the same LLD 23.

| Kernel | Uncompressed | gzip -9 | Brotli 11 |
| --- | --- | --- | --- |
| `wasm` | 5,612,279 | 1,905,908 | 1,522,933 |
| #120 + #122 | 5,349,730 | 1,809,446 | 1,450,838 |
| Linker script | 5,329,811 | 1,803,245 | 1,445,063 |

## Speed

Each run starts a new process, and the three kernels take turns. Boot is the time
from `bootMachine()` to the first line of `/init`. Values are medians, with ranges
in brackets.

| Node | `wasm` | #120 + #122 | Linker script |
| --- | --- | --- | --- |
| Boot, ms (30 runs) | 1,250 (1,093 to 2,606) | 1,224 (1,077 to 2,263) | 1,199 (1,094 to 2,328) |
| getppid, ns (15) | 244 (215 to 346) | 182 (160 to 254) | 172 (159 to 406) |
| 64-byte pipe write and read, ns (15) | 1,248 (1,080 to 1,846) | 999 (884 to 1,336) | 1,011 (918 to 2,261) |
| Context switch, 1 CPU, µs (11) | 24.3 (6.7 to 28.7) | 21.9 (4.9 to 26.7) | 22.5 (4.7 to 25.0) |

| Chromium | `wasm` | #120 + #122 | Linker script |
| --- | --- | --- | --- |
| Boot, ms (26 runs) | 738 (660 to 2,144) | 684 (604 to 1,783) | 692 (631 to 1,806) |
| getppid, ns (11) | 236 (221 to 263) | 186 (172 to 221) | 184 (176 to 232) |
| 64-byte pipe write and read, ns (11) | 1,061 (1,020 to 1,339) | 909 (879 to 1,132) | 907 (889 to 1,129) |
| Context switch, 2 CPUs, µs (11) | 47.5 (34.6 to 51.8) | 43.9 (29.4 to 48.9) | 44.2 (43.1 to 51.2) |

The script makes getppid 22 to 30% faster than `wasm`, and the pipe 14 to 19%. The
differences from #120 + #122, and all differences in boot and context switches,
are within the noise.

## Where everything ends up in memory

| Range | Contents |
| --- | --- |
| `0x000000` to `0x010000` | Boot stack |
| `0x010000` | `_stext` = `_etext`, `__sched_text` and `__cpuidle_text`, all empty |
| `0x010000` to `0x070000` | Read-only data |
| `0x070000` to `0x129060` | Data. `init_stack` is at `0x080000`, aligned to 128 KB |
| `0x130000` to `0x150000` | Init data and the first copy of the per-cpu variables, freed after boot |
| `0x150000` to `0x18d1d1` | `.bss` |

Text sections match nothing, because functions are not in linear memory and object
files do not keep a function's section name. `is_kernel_text()` is therefore false
for every address, as it is today.

Memory is shared, so all data segments are passive and `__wasm_init_memory` copies
them once. It also zeroes `.bss` and every gap that the script skips inside a
section, and neither is stored in the file.

## What goes away

| Repository | Lines removed | Lines added |
| --- | --- | --- |
| linux | 645 | 136 |
| distro | 15 | 2 |
| llvm-project, `lld/wasm` and its docs | 6 | 758 |
| llvm-project, tests | 0 | 475 |

| linux file | Removed | Added |
| --- | --- | --- |
| `arch/wasm/kernel/sections.c` | 165 | 0 |
| `arch/wasm/scripts/sections.pl` | 74 | 0 |
| `init/main.c` | 67 | 2 |
| `arch/wasm/include/asm/sections.h` | 42 | 1 |
| `include/linux/init.h` | 35 | 0 |
| `kernel/sched/sched.h` | 34 | 13 |
| `arch/wasm/kernel/setup.c` | 23 | 0 |
| `drivers/of/of_reserved_mem.c` | 21 | 0 |
| `mm/mm_init.c` | 20 | 2 |
| `arch/wasm/Makefile` | 21 | 10 |
| `scripts/link-vmlinux.sh` | 17 | 6 |
| `kernel/sched/core.c` | 14 | 9 |
| `kernel/ksysfs.c` | 11 | 2 |
| `arch/wasm/include/asm/percpu.h` | 10 | 0 |
| `kernel/time/timer.c` | 10 | 0 |
| `lib/buildid.c` | 10 | 1 |
| `scripts/Makefile.vmlinux_o` | 9 | 0 |
| `include/linux/percpu-defs.h` | 8 | 1 |
| `usr/initramfs_data.S` | 2 | 16 |
| `arch/wasm/kernel/vmlinux.lds.S` | 0 | 50 |
| 22 other files | 52 | 23 |

In linux, 28 generic files differed from upstream because there was no script.
Those differences are gone except in `usr/initramfs_data.S`, because the wasm
assembler rejects section flags, and on 7.4 the `System.map` condition.
`wasm` has since gained #132, #161 and #171, which add nothing to this list and
merge cleanly.

The host loses two jobs: finding section addresses, and loading the built-in
initramfs. The import `boot.get_initramfs` is gone, and none was added.

## Things to know before landing it

- **The kernel repository's CI goes first.** It builds with stock LLVM 19 from
  nixpkgs, whose wasm-ld has no `-T`. The `ci` ruleset on `wasm` requires its
  `build` check, so that rule has to go when the workflow does.
- `flake.nix` in the kernel repository uses the same LLVM 19, so `nix build` there
  stops working when the script lands.
- #90 also touches `sections.*`, so it needs a rebase if this lands first.
- Freeing init memory now works, and returns 128 KB after boot.
- `clear_warn_once` looked for `.data.once`, but the section is `.data..once`. The
  script fixes that. It only matters with `DEBUG_FS`, which is off.
- On 7.4, conflicts were limited to files this deletes and one `Makefile` hunk.
  `vmlinux.lds.S` is the same on both versions, and both boot to `/init`. That was
  tested on #111's branch. On `integration/linux-7.4` the kernel links, but we did
  not boot it, because it needs a newer host import, `kernel.exec_cache_drop`.
- `kernel/linker-script` in distro still pins the old kernel, so its kernel
  package does not build until the toolchain and kernel pins move.
- The initramfs is linked in. It is 512 bytes, so it costs nothing measurable.
