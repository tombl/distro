import json, subprocess
def body(r,n): return json.loads(subprocess.check_output(['gh','pr','view',str(n),'-R',f'tombl/{r}','--json','body']))['body'].rstrip()
def save(r,n,s): subprocess.run(['gh','pr','edit',str(n),'-R',f'tombl/{r}','--body-file','-'],input=s+'\n',text=True,check=True)
def rep(s,a,b):
    assert s.count(a)==1,(a,s.count(a)); return s.replace(a,b)
M='https://github.com/tombl/musl/pull/%d'
def cut(s):
    i=s.index('**Merging.**'); return s[:i].rstrip()
VIA=f"**Don't merge this here.** {M%21} brings this commit into `master`, together with the others of the four, in one merge."
s18=cut(body('musl',18))+'\n\n**Merging.** '+VIA
s19=rep(cut(body('musl',19)),f' It lands with https://github.com/tombl/llvm-project/pull/6, and after {M%18}. Use a merge commit, so that the commit distro pins stays valid.',' It has to land with https://github.com/tombl/llvm-project/pull/6.')+'\n\n**Merging.** '+VIA+' This PR is closed by hand after that.'
s20=rep(cut(body('musl',20)),f'\n\n**Lands after** {M%19}.','')+'\n\n**Merging.** '+VIA+' This PR is closed by hand after that.'
s21=rep(cut(body('musl',21)),f'**Lands after** {M%20}. BusyBox needs','BusyBox needs')+f'''

**Merging**
- **This one merge brings in four PRs:** {M%18}, {M%19}, {M%20} and this one. They are read separately, and this page shows all four together. [The change that belongs to this PR](https://github.com/tombl/musl/commit/bcb4bba17536893ccdb796f8d5b834c06d7fae45) is one commit.
- Use a merge commit, so that the commit distro pins stays valid.
- It has to land with https://github.com/tombl/llvm-project/pull/6: with {M%19} in, this libc no longer links with LLVM 22.
- Afterwards, once `master` is checked to contain the commits of all four, {M%19} and {M%20} are closed by hand with a link to this PR.'''
L=rep(body('llvm-project',6),'**Merging**','''**Compared with upstream.** The base branch is exactly the commit that upstream tagged `llvmorg-23.1.8` (8bd1f7f0e771). On top of it are 15 commits, all ours, with no merges: 38 files, 858 lines added and 134 deleted.

`git range-diff` between our patches on 22.1.8 and on 23.1.8:

| Patches | Result |
|---|---|
| 3, 4, 5, 7, 9, 10, 12 | the same |
| 1, clang: add wasm linux target | uses LLVM 23's new helper for library paths |
| 2, llvm: support wasm without mmap and fork | only the code around it changed |
| 6, default Linux table base to 3 | only the code around it changed |
| 8, use the WebAssembly C++ ABI on Linux | only the code around it changed |
| 11, distinguish Linux executables from partial links | fitted to LLVM 23's new cooperative threading, and to the library path helper |
| 13, 14, 15 | new, described above |

<details><summary>Commands</summary>

```sh
git ls-remote https://github.com/llvm/llvm-project 'refs/tags/llvmorg-2[23].1.8^{}'
git log --oneline 8bd1f7f0e771..wasm-linux-23
git diff --stat 8bd1f7f0e771 wasm-linux-23
git range-diff ca7933e47d3a..wasm-linux 8bd1f7f0e771..wasm-linux-23
```

ca7933e47d3a is upstream's `llvmorg-22.1.8`, and `wasm-linux` is our port on it.
</details>

**Merging**''')
B=rep(body('busybox',8),'**Merging.**','''**Compared with upstream.** This moves from upstream's 1.37.0 plus 58 commits (14f57f5357cb) to its 1.38.0 tag (fc71374dfccd). The branch differs from that tag in 48 files, 2,097 lines added and 1,210 deleted:
- **17 changes of ours:** 14 from before the move, and three new ones for `rpm`, `yescrypt` and Ctrl+Z. The Ctrl-C fix is in the history twice, because `master` has it as a squashed commit.
- **Two of upstream's own fixes from after 1.38.0**, both in `shell/ash.c`: 3aac47d37 is upstream's a448b6d5b, and b6b6ef7cc is upstream's 5eee8017a. They change the same lines as upstream's commits.

This is a merge, so our 14 older commits are unchanged and `git range-diff` on them shows nothing. What changed is in the merge commit. Comparing our whole patch on the old base with our whole patch on 1.38.0, 34 files have the same changes and 14 don't:

| File | What changed in our patch |
|---|---|
| `networking/ssl_client.c`, `networking/ssl_server.c` | new: upstream now starts a program with `vfork()` here, and we use `clone()` |
| `libbb/vfork_daemon_rexec.c`, `include/libbb.h` | new helper `xspawn_piped()` for those two and `ifupdown` |
| `networking/ifupdown.c` | uses that helper, so our patch is shorter |
| `networking/httpd.c`, `networking/nc.c`, `shell/ash.c`, `shell/hush.c` | our `clone()` changes redone on upstream's reworked code |
| `util-linux/nsenter.c`, `util-linux/unshare.c`, `libbb/xfuncs_printf.c` | upstream itself stopped using `xvfork_parent_waits_and_exits()`, so we replace its new code there and no longer remove the function |
| `scripts/trylink`, `scripts/kconfig/lxdialog/check-lxdialog.sh` | our changes are dropped, and upstream's files are used |

distro doesn't build `hush`, so its part isn't tested there.

<details><summary>Commands</summary>

```sh
git fetch https://git.busybox.net/busybox tag 1_38_0
git log --no-merges 1_38_0..upstream-1.38.0
git diff --stat 1_38_0 upstream-1.38.0
git show --remerge-diff 98bf900e8
# our whole patch, before and after, for each file
git diff 14f57f5357cb 611724a58 -- "$file"
git diff 1_38_0 98bf900e8 -- "$file"
# upstream's later fixes
git range-diff 3aac47d37^! a448b6d5b^!
git range-diff b6b6ef7cc^! 5eee8017a^!
```
</details>

**Merging.**''')
for r,n,s in (('musl',18,s18),('musl',19,s19),('musl',20,s20),('musl',21,s21),('llvm-project',6,L),('busybox',8,B)): save(r,n,s)
