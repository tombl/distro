p='docs/linker-script.md'
s=open(p).read()
def r(a,b):
    global s
    assert s.count(a)==1,a
    s=s.replace(a,b)
r("""wasm-ld can read a linker script with 632 new lines, or 722 with a lexer of its
own, and the kernel then links and boots with upstream's `vmlinux.lds.h` unedited. `sections.pl`,
`sections.json`,""","""wasm-ld can read a linker script with 722 new lines, and the kernel then links and
boots with upstream's `vmlinux.lds.h` unedited. `sections.pl`, `sections.json`,""")
r("""This is a prototype on branches in three repositories. Two decisions are open:
which lexer to use, and how the kernel repository's own CI gets a linker that
reads scripts.
""","""This is a prototype on branches in three repositories. Tom has decided that
wasm-ld gets its own lexer, and that the kernel repository's CI goes away.
""")
r("""| tombl/llvm-project | `lld/wasm-linker-script` | Script support, on `wasm-linux-23` |
| tombl/llvm-project | `lld/wasm-linker-script-own-lexer` | The same, with a private lexer and `lld/ELF` untouched |
""","""| tombl/llvm-project | `lld/linker-script` | Script support with its own lexer, on `wasm-linux-23` |
""")
r("""| tombl/distro | `kernel/linker-script` |""","""| tombl/linux | `ci/remove` | The removal of the CI workflow, on `wasm` |
| tombl/distro | `kernel/linker-script` |""")
r("## Lexer: write our own, 90 lines, and leave ELF alone","## Lexer: our own, 90 lines, with ELF left alone")
r("""the writer and the garbage collector, `lld/wasm` grows by 632 lines, plus 475
lines of tests.""","""the writer, the garbage collector and the lexer, `lld/wasm` grows by 722 lines,
plus 475 lines of tests.""")
r("| llvm-project, `lld/wasm` and its docs | 6 | 668 |\n| llvm-project, the lexer move | 26 | 28 |\n","| llvm-project, `lld/wasm` and its docs | 6 | 758 |\n")
r("""- **The kernel repository's CI would break.** It builds with stock LLVM 19 from
  nixpkgs, whose wasm-ld has no `-T`.
""","""- **The kernel repository's CI goes first.** It builds with stock LLVM 19 from
  nixpkgs, whose wasm-ld has no `-T`. The `ci` ruleset on `wasm` requires its
  `build` check, so that rule has to go when the workflow does.
- `flake.nix` in the kernel repository uses the same LLVM 19, so `nix build` there
  stops working when the script lands.
""")
open(p,'w').write(s)
