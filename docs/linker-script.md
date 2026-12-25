# A linker script for the kernel

wasm-ld can read a linker script with about 540 new lines, and the kernel then
links and boots with upstream's `vmlinux.lds.h` unedited. `sections.pl`,
`sections.json`, wasm2wat, `chosen.sections`, `init_sections()` and the per-cpu
remap are gone, on 7.1.5 and on Linux 7.4.

This is a prototype on branches in three repositories. The test suites and the speed
measurements have not run yet. Two decisions are open: which lexer to use, and
how the kernel repository's own CI gets a linker that reads scripts.

| Repository | Branch | What it holds |
| --- | --- | --- |
| tombl/llvm-project | `lld/wasm-linker-script` | Script support, on `wasm-linux-23` |
| tombl/llvm-project | `lld/wasm-linker-script-own-lexer` | The same, with a private lexer and `lld/ELF` untouched |
| tombl/linux | `wasm-linker-script` | The script, on `wasm` 1924d3a0aac8 |
| tombl/distro | `kernel/linker-script` | The host without section addresses |

## Lexer: write our own, 90 lines, and leave ELF alone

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
the writer and the garbage collector, `lld/wasm` grows by 632 lines, plus 475
lines of tests.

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

## What goes away

| Repository | Lines removed | Lines added |
| --- | --- | --- |
| linux | 645 | 136 |
| distro | 15 | 2 |
| llvm-project, `lld/wasm` and its docs | 6 | 668 |
| llvm-project, the lexer move | 26 | 28 |
| llvm-project, tests | 0 | 475 |

In linux, 28 generic files differed from upstream because there was no script.
Those differences are gone except in `usr/initramfs_data.S`, because the wasm
assembler rejects section flags, and on 7.4 the `System.map` condition.
`wasm` has since gained #132, #161 and #171, which add nothing to this list and
merge cleanly.

The host loses two jobs: finding section addresses, and loading the built-in
initramfs. The import `boot.get_initramfs` is gone, and none was added.

## Things to know before landing it

- **The kernel repository's CI would break.** It builds with stock LLVM 19 from
  nixpkgs, whose wasm-ld has no `-T`.
- Freeing init memory now works, and returns 128 KB after boot.
- `clear_warn_once` looked for `.data.once`, but the section is `.data..once`. The
  script fixes that. It only matters with `DEBUG_FS`, which is off.
- On 7.4, conflicts were limited to files this deletes and one `Makefile` hunk.
  `vmlinux.lds.S` is the same on both versions, and both boot to `/init`.
- The initramfs is linked in. It is 512 bytes, so it costs nothing measurable.
