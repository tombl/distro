# usage: pr-edit.py <in> <out> <distro|linux>
import sys
s = open(sys.argv[1]).read()
def sub(a, b, new):
    global s
    i = s.index(a); j = s.index(b, i) if b else len(s)
    s = s[:i] + new + s[j:]
order = """https://github.com/tombl/distro/pull/698, then https://github.com/tombl/linux/pull/161 with its pin PR, then https://github.com/tombl/linux/pull/169 with https://github.com/tombl/distro/pull/697, then https://github.com/tombl/linux/pull/163 with https://github.com/tombl/distro/pull/608."""
if sys.argv[3] == "distro":
    sub("**The kernel pin here", "A guest program", """**The kernel pin here is temporary.** It points at the head of https://github.com/tombl/linux/pull/169, and moves to `wasm` once that PR is merged.

""")
    sub("A host that forwards", "## What still", """A host that forwards a signal gets its answer too: `child.kill("SIGTERM")` on a loop ends it in 39 ms, and on main is still waiting after 10 s.

`poweroff` works again as well. Since #700 the guest's PID 1 waits for every process to end first, so on main one program that computes and ignores SIGTERM holds it up for ever. The new test for that passes here, and times out on main with one CPU and with two.

""")
    sub("- #600 made calls", "## The Firefox", """- #600 made calls wait for a guest that computes, and its test expected them to stay blocked. They are answered now, so the test expects that.
- A WebKit page that opens and closes many guests sometimes stops for good. That happened on 1 of 72 pages on main and on 1 of 72 with this change, so nothing shows that this PR causes it, but it is too few to rule out a small difference. I inspected main's page only. Its garbage collection seems stuck, which https://github.com/tombl/linux/pull/163 may fix.

""")
    sub("## Order", "## Checks", "## Order\n\n" + order.replace("https://github.com/tombl/linux/pull/169 with https://github.com/tombl/distro/pull/697", "https://github.com/tombl/linux/pull/169 with this") + """

#163 and #169 change the same code in `irq.c`, and #163's limit on sleeps must also cover the new workers here. https://github.com/tombl/linux/pull/102 conflicts with the kernel half too. Whichever lands second resolves that.

""")
    sub("## Checks", "Replaces #563", """## Checks

This adds no Nix checks. The browser suite runs the two new C programs from two test disks. An earlier version ran them as the Nix checks `kill-busy` (4 CPUs), `busy-cpu` (1 CPU) and `busy-cpu-smp` (2 CPUs). All three passed in CI, and are to return as Node tests on #691.

@CHECKS@

""")
else:
    sub("**Order.**", "With #91, an", "**Order.** " + order.replace("https://github.com/tombl/linux/pull/169 with", "this with") + """ #163's limit on long sleeps must also cover the new workers here, or the Safari hang it fixes comes back through them. A trial merge is on `trial/91-163-interrupt-user-mode`. It compiles and hasn't been booted.

""")
    sub("**Proof.**", "Replaces #131", """**Proof.** https://github.com/tombl/distro/pull/697 has the tests and the measurements, and pins this branch's head. @CHECKS@

""")
open(sys.argv[2], "w").write(s)
