import subprocess,sys
def gh(*a,**k): return subprocess.run(["gh",*a],check=True,capture_output=True,text=True,**k).stdout
get=lambda: gh("pr","view","8","-R","tombl/busybox","--json","body","--jq",".body").rstrip("\n").replace("\r\n","\n")
b=get()
def rep(old,new):
    global b
    assert b.count(old)==1,(b.count(old),old[:60])
    b=b.replace(old,new)
rep("This moves from upstream's 1.37.0 plus 58 commits (14f57f5357cb) to its 1.38.0 tag (fc71374dfccd).",
"This moves from upstream's 1.37.0 plus 58 commits (14f57f5357cb) to its 1.38.0 tag (fc71374dfccd). Those 58 commits are all upstream's own, and 1.38.0 contains every one of them, so none had to be carried over. We had 14 patches on top of them.")
rep("The Ctrl-C fix is in the history twice, because `master` has it as a squashed commit.",
"The Ctrl-C fix is in the history twice, because `master` has it as a squashed commit. So `git log --no-merges` lists 20 commits for these 19 changes.")
rep("""This is a merge, so our 14 older commits are unchanged and `git range-diff` on them shows nothing. What changed is in the merge commit. Comparing our whole patch""",
"""**Our patches, one by one.** This is a merge, so `git range-diff` on the branch shows all 14 older commits as identical and five as new. The merge commit holds the adaptations. To find which patches they belong to, I replayed the 14 onto 1.38.0, compared those with `git range-diff`, and used `git blame` to check which of each patch's lines are still there after the merge. No patch was dropped as a whole.

| # | Our patch | In the move to 1.38.0 |
|---|---|---|
| 1 | 7f509d281 wasm buildability | partly dropped: upstream's `trylink` and `check-lxdialog.sh` are used, the other two files are the same |
| 2 | 1b45d110f remove mmap calls | only surrounding code changed |
| 3 | a401b387f replace fork calls with clone | adapted: `hush.c`, `xfuncs_printf.c` |
| 4 | 7e538434a hush: fix the clone calls | nothing to carry over: patch 5 had already replaced all its lines |
| 5 | 4ad91c87e nommu: preserve fork semantics with callback clone | adapted: `httpd.c`, `ifupdown.c`, `nc.c`, `hush.c`, `nsenter.c`, `unshare.c` |
| 6 | 6b30889c1 libbb: mark vforked children | identical |
| 7 | 2d03e9d42 libbb: leave vforked children through _exit | only surrounding code changed |
| 8 | 94c482cf1 use bb_vfork() for the remaining vfork() calls | only surrounding code changed |
| 9 | 0ef30c97d testsuite: exercise vforked children that fail to exec | identical |
| 10 | 2231b0099 ash: allow ash without an MMU | identical |
| 11 | 50c66f4d2 ash: fork through callback clone | adapted: also covers upstream's new `vforkexec()` |
| 12 | 023a13b43 ash: enter the kernel once per evaluated node | identical |
| 13 | 7a7adb6ed timeout: detach the watcher's stdio | identical |
| 14 | 611724a58 ash: pass on a ^C that arrives while a command starts | adapted: one line moved, and `vforkexec()` passes on the ^C too |
| 15 to 17 | 67aa7885f `rpm`, 109627673 `yescrypt`, 714e1944e Ctrl+Z | new, ours |
| 18, 19 | 3aac47d37, b6b6ef7cc | new, upstream's own later fixes |

**The same by file.** Comparing our whole patch""")
rep("git show --remerge-diff 98bf900e8\n","""git show --remerge-diff 98bf900e8
# the 58 commits: all upstream's, none missing from 1.38.0 (prints 0)
git log --format='%an %s' 1_37_0..14f57f5357cb
git rev-list --count 1_38_0..14f57f5357cb
# our patches as they are in the branch: 14 identical, 5 new
git range-diff -s 14f57f5357cb..611724a58 1_38_0..b6b6ef7cc
# our patches replayed: 1, 3, 4, 5, 7, 11 and 14 stop on conflicts
git checkout --detach 1_38_0
git cherry-pick 14f57f5357cb..611724a58
git range-diff 14f57f5357cb..611724a58 1_38_0..HEAD
# which patch each line belongs to, before and after the merge
git blame -s 611724a58 -- "$file"
git blame -s 98bf900e8 -- "$file"
""")
open("/tmp/bb8.md","w").write(b+"\n")
gh("pr","edit","8","-R","tombl/busybox","--body-file","/tmp/bb8.md")
assert get()==b; print("updated and verified")
