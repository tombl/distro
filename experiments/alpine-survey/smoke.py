#!/usr/bin/env python3
"""Runs jobs/NAME.sh, or the program made from jobs/NAME.c, in a guest that has what NAME's build installed.

usage: smoke.py ROOT TAG NAME...
"""
import json, os, pathlib, shutil, subprocess, sys
root, tag, names = pathlib.Path(sys.argv[1]).resolve(), sys.argv[2], sys.argv[3:]; here = pathlib.Path(__file__).resolve().parent
info = json.loads((root / "meta/packages.json").read_text())["info"]
clang = next(l for l in (root / "base-usr/bin/cc").read_text().splitlines() if l.startswith("exec ")).split()[1]
def frag(n, tags):
    for t in tags:
        if (root / "res" / t / n / "ok").exists(): return root / "res" / t / n / "pkg"
def closure(n, seen):
    for d in info[n]["needs"]:
        if d not in seen: seen.append(d); closure(d, seen)
    return seen
for n in names:
    sys_ = root / "smoke" / n; shutil.rmtree(sys_, ignore_errors=True); sys_.parent.mkdir(exist_ok=True)
    subprocess.run(["cp", "-r", root / "bbroot", sys_], check=True)
    frags = [frag(n, [tag])] + [frag(d, ["override", "base", "beneath"]) for d in closure(n, [])]
    if not frags[0]: print(f"{n}: not built"); continue
    for f in filter(None, reversed(frags)):
        # Programs, data and configuration, over BusyBox's links. Headers and archives stay behind.
        subprocess.run(["rsync", "-a", "--exclude=/usr/include", "--exclude=*.a", "--exclude=/usr/share/doc", "--exclude=/usr/share/man", "--exclude=/usr/share/locale", f"{f}/", f"{sys_}/"], check=True)
    # ncurses' cross build could not run its own tic, so it has no terminal database; a build in a guest has one.
    if (ti := next(pathlib.Path("/nix/store").glob("*-ncurses-6.*/share/terminfo/x/xterm"), None)): (sys_ / "usr/share/terminfo/x").mkdir(parents=True, exist_ok=True); shutil.copy(ti, sys_ / "usr/share/terminfo/x/xterm")
    job = here / "jobs" / f"{n}.sh"
    if (c := next((p for p in (here / "jobs" / f"{n}.c", here / "jobs" / f"{n}.cpp") if p.exists()), None)):
        usr = root / "smoke" / f"{n}.usr"; shutil.rmtree(usr, ignore_errors=True); subprocess.run(["cp", "-al", root / "base-usr", usr], check=True)
        for f in reversed(list(filter(None, frags))): subprocess.run(["cp", "-alf", *[f / "usr" / s for s in ("include", "lib") if (f / "usr" / s).is_dir()], usr], check=False, stderr=subprocess.DEVNULL)
        libs = c.read_text().split("LIBS:")[1].split("*/")[0].split()
        r = subprocess.run([clang + ("++" if c.suffix == ".cpp" else ""), "--target=wasm32-unknown-linux-musl", f"--sysroot={usr}", "-O1", "-w", c, *[f"-I{usr}/include{l[2:]}" if l.startswith("-I/") else l for l in libs], "-o", sys_ / "usr/bin/job"], capture_output=True, text=True)
        shutil.rmtree(usr, ignore_errors=True)
        if r.returncode: print(f"{n}: FAIL to link\n{r.stderr[-900:]}"); continue
    (sys_ / "job.sh").write_text("set -e\ncd /tmp\n" + (job.read_text() if job.exists() else "job\n") + "\necho SMOKE OK\n")
    try: r = subprocess.run(["node", root / "lw/packages/lowland/src/cli/cli.ts", "run", "-v", f"{sys_}:/:O", "sh", "/job.sh"], capture_output=True, text=True, timeout=90, errors="replace"); out, code = r.stdout + r.stderr, r.returncode
    except subprocess.TimeoutExpired as e: out, code = (e.stdout or b"").decode(errors="replace") + (e.stderr or b"").decode(errors="replace"), "timeout"
    ok = code == 0 and "SMOKE OK" in out
    print(f"{n}: {'ok' if ok else f'FAIL ({code})'}" + ("" if ok else "\n    " + "\n    ".join((lambda o: o if len(o) < 30 else o[:16] + ["..."] + o[-6:])(out.strip().splitlines()))), flush=True)
    shutil.rmtree(sys_, ignore_errors=True)
