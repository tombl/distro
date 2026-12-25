import subprocess,json,time
R=["-R","tombl/musl"]
def gh(*a):
    p=subprocess.run(["gh",*a],capture_output=True,text=True)
    if p.returncode: raise SystemExit(f"FAILED {a[:4]}: {p.stderr}")
    return p.stdout
def view(f): return json.loads(gh("pr","view","21",*R,"--json",f))
H="bcb4bba17536893ccdb796f8d5b834c06d7fae45"
b=view("body")["body"].replace("\r\n","\n").rstrip("\n")
i=b.index("**Merging**"); assert b.count("**Merging**")==1
u="https://github.com/tombl/musl/"
new=b[:i]+f"""**The four commits.** This page shows four changes, which were read separately. Without each one:
- [483d63b7]({u}commit/483d63b76aa5437b9a3c588b0ede1c1400988cfd) ({u}pull/18): growing a large buffer copies all of it at every step, so growing one to 32 MB takes 8.5 s instead of 4 ms.
- [1b8ad51e]({u}commit/1b8ad51e149e7ea54752bce22ce234ccc1d2f4a5) ({u}pull/19): with LLVM 23, no program that uses `setjmp` links.
- [057842c7]({u}commit/057842c79f0ed97be83f084b910439aab02bc8de) ({u}pull/20): `pthread_cancel()` never ends a thread that is blocked in a system call.
- [bcb4bba1]({u}commit/{H}) (this PR): Ctrl+Z while a program starts another one can hang the shell.

**Merging**
- **Use a merge commit**, so that the commit https://github.com/tombl/distro/pull/588 pins stays in `master`.
- It has to land with https://github.com/tombl/llvm-project/pull/6: with {u}pull/19 in, this libc no longer links with LLVM 22.
- Once `master` is checked to contain all four commits, {u}pull/18, {u}pull/19 and {u}pull/20 are closed with a link to this PR, unless GitHub has already marked them merged.
"""
gh("pr","edit","21",*R,"--base","master")
for _ in range(8):
    time.sleep(4); v=view("baseRefName,headRefOid,mergeable,mergeStateStatus,isDraft,commits,changedFiles,additions,deletions")
    if v["mergeable"]!="UNKNOWN": break
c=[x["oid"][:8] for x in v["commits"]]
print({k:x for k,x in v.items() if k!="commits"},c)
assert v["baseRefName"]=="master" and v["headRefOid"]==H and v["mergeable"]=="MERGEABLE" and c==["483d63b7","1b8ad51e","057842c7","bcb4bba1"],"STOP"
open("/tmp/m21.md","w").write(new); gh("pr","edit","21",*R,"--body-file","/tmp/m21.md")
assert view("body")["body"].replace("\r\n","\n").rstrip("\n")==new.rstrip("\n")
gh("pr","ready","21",*R); print("ready",view("isDraft,headRefOid,baseRefName,mergeStateStatus"))
