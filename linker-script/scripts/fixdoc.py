p='docs/linker-script.md'
s=open(p).read()
def r(a,b):
    global s
    assert s.count(a)==1,a
    s=s.replace(a,b)
r("""wasm-ld can read a linker script with about 540 new lines, and the kernel then
links and boots""","""wasm-ld can read a linker script with 632 new lines, or 722 with a lexer of its
own, and the kernel then links and boots""")
r("""It is smaller than #120 and #122 together, equally fast, and passes all 157 checks
in distro, including the browser suites in Chromium, Firefox and WebKit. Those ran
with a prebuilt kernel, because no toolchain with this wasm-ld is pinned yet.
""","""It is smaller than #120 and #122 together and equally fast. In distro, 156 of 157
checks pass with it, including the guest suite in Node and the browser suites in
Chromium, Firefox and WebKit. The other, `formatting`, failed only on the scratch
package that supplied the prebuilt kernel, and passes on the branch itself. The
kernel was prebuilt because no toolchain with this wasm-ld is pinned yet.
""")
r("""This is a prototype on branches in three repositories. Two decisions are open: which lexer to use, and
how the kernel repository's own CI gets a linker that reads scripts.
""","""This is a prototype on branches in three repositories. Two decisions are open:
which lexer to use, and how the kernel repository's own CI gets a linker that
reads scripts.
""")
r("""  `vmlinux.lds.S` is the same on both versions, and both boot to `/init`.
""","""  `vmlinux.lds.S` is the same on both versions, and both boot to `/init`. That was
  tested on #111's branch. On `integration/linux-7.4` the kernel links, but we did
  not boot it, because it needs a newer host import, `kernel.exec_cache_drop`.
- `kernel/linker-script` in distro still pins the old kernel, so its kernel
  package does not build until the toolchain and kernel pins move.
""")
open(p,'w').write(s)
