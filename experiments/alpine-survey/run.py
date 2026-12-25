#!/usr/bin/env python3
"""Builds the packages select.py chose, dependencies first, with Alpine's own build scripts.

usage: run.py ROOT [NAME...]    (names: only those, again)
Environment: WORKERS, JOBS, LIMIT (seconds for each), TAG (a separate result set), USE (result set for dependencies)
"""
import concurrent.futures as cf, hashlib, json, os, pathlib, re, shutil, signal, subprocess, sys, threading, time, urllib.request

root = pathlib.Path(sys.argv[1]).resolve(); only = sys.argv[2:]
here = pathlib.Path(__file__).resolve().parent
tag = os.environ.get("TAG", "base"); extra_tag = os.environ.get("USE", "base")
workers, jobs, limit = (int(os.environ.get(k, d)) for k, d in (("WORKERS", 7), ("JOBS", 2), ("LIMIT", 300)))
data = json.loads((root / "meta/packages.json").read_text()); info = data["info"]; top = data["top"]
res, work, dl = root / "res" / tag, root / "work" / tag, root / "dl"
for d in (res, work, dl): d.mkdir(parents=True, exist_ok=True)
MIRROR = "https://distfiles.alpinelinux.org/distfiles/v3.23/"

def rewrite(text):
    """Static instead of shared, and no introspection, which runs what it builds. Nothing here is about a program."""
    for a, b in (
        (r"--disable-static\b", "--enable-static"), (r"--enable-shared\b(?!=)", "--disable-shared"),
        (r"(--default-library[= ]|-Ddefault_library=)(shared|both)", r"\1static"), (r"(BUILD_SHARED_LIBS(?::BOOL)?)=[A-Za-z0-9\"]+", r"\1=OFF"),
        (r"-ffat-lto-objects|-flto=auto|-flto=thin|-flto\b", ""), (r"-Db_lto=true", "-Db_lto=false"),
        (r"(-Dintrospection|-Dgir|-Dvapi|-Denable-introspection|-Denable_introspection)=enabled", r"\1=disabled"),
        (r"(-Dintrospection|-Dgir|-Dvapi|-Denable-introspection|-Denable_introspection)=(true|yes)", r"\1=false"),
        (r"--enable-introspection\b(=yes)?", "--disable-introspection"), (r"--enable-vala\b", "--disable-vala"),
        # Python modules are shared libraries.
        (r"--(enable|with)-python3?\b(=\S+)?", lambda m: f"--{dict(enable='disable')['enable'] if m[1] == 'enable' else 'without'}-python"), (r"(-Dpython3?)=(enabled|true)", lambda m: m[1] + ("=disabled" if m[2] == "enabled" else "=false")),
        # Alpine's utmp replacement. musl has stubs.
        (r"-lutmps\b|-lskarnet\b|-I/usr/include/utmps\b|\$\(pkg-config [^)]*utmps\)", ""),
    ): text = re.sub(a, b, text)
    return text

def fetch(name):
    sums = dict(reversed(l.split(None, 1)) for l in re.findall(r"^[0-9a-f]{128}  \S+$", (root / "aports" / info[name]["repo"] / name / "APKBUILD").read_text(), re.M))
    for s in info[name]["source"]:
        if "://" not in s: continue
        f, _, url = s.rpartition("::"); f = f or url.rsplit("/", 1)[1]; path = dl / f
        if path.exists(): continue
        for u in (MIRROR + f, url):
            try:
                tmp = dl / f".{f}.{threading.get_ident()}"
                subprocess.run(["curl", "-sSfL", "-m", "60", "--max-filesize", "250000000", "-o", tmp, u], check=True, capture_output=True)
                if sums.get(f) and hashlib.sha512(tmp.read_bytes()).hexdigest() != sums[f]: raise ValueError("checksum")
                tmp.rename(path); break
            except Exception as e: err = e
        else: return f"{f}: {err}"

def fragment(dep):
    for t in ("override", tag, extra_tag):
        p = root / "res" / t / dep
        if (p / "ok").exists(): return p / "pkg"

def closure(name, seen):
    for d in info[name]["needs"]:
        if d not in seen: seen.append(d); closure(d, seen)
    return seen

def merge_into(frag, usr):
    for sub in ("include", "lib", "share"):
        for src in ((frag / "usr" / sub),):
            for dirpath, _, files in os.walk(src):
                to = usr / sub / os.path.relpath(dirpath, src); to.mkdir(parents=True, exist_ok=True)
                for f in files:
                    if f.endswith(".la"): continue
                    if not (to / f).exists() and not (to / f).is_symlink(): os.link(os.path.join(dirpath, f), to / f, follow_symlinks=False)
    # *-config scripts are run by the build machine.
    b = frag / "usr/bin"
    for f in (b.iterdir() if b.is_dir() else ()):
        if f.is_file() and not (usr / "bin" / f.name).is_symlink() and open(f, "rb").read(2) == b"#!" and not (usr / "bin" / f.name).exists(): os.link(f, usr / "bin" / f.name)

def kinds(pkg):
    n = dict(wasm=[], elf=[], archives=0, elf_archives=0)
    for d, _, files in os.walk(pkg):
        for f in files:
            p = os.path.join(d, f)
            if os.path.islink(p): continue
            with open(p, "rb") as h: head = h.read(4096)
            if head[:4] == b"\0asm": n["wasm"].append(os.path.relpath(p, pkg))
            elif head[:4] == b"\x7fELF": n["elf"].append(os.path.relpath(p, pkg))
            elif head[:8] == b"!<arch>\n": n["archives"] += 1; n["elf_archives"] += b"\x7fELF" in open(p, "rb").read(200000) and b"\0asm" not in open(p, "rb").read(200000)
    return n

def build(name):
    out = res / name; shutil.rmtree(out, ignore_errors=True); out.mkdir(parents=True)
    w = work / name; shutil.rmtree(w, ignore_errors=True); w.mkdir(); start = time.time()
    r = dict(name=name, needs=closure(name, []))
    r["missing"] = [d for d in r["needs"] if not fragment(d)]
    if e := fetch(name): r.update(ok=False, phase="fetch", error=e)
    else:
        aport = root / "aports" / info[name]["repo"] / name; usr = w / "usr"
        subprocess.run(["cp", "-al", root / "base-usr", usr], check=True)
        for d in r["needs"]:
            if f := fragment(d): merge_into(f, usr)
        (w / "work").mkdir(); (w / "work/APKBUILD").write_text(rewrite((aport / "APKBUILD").read_text())); (w / "tmp").mkdir()
        cmd = ["bwrap", "--unshare-all", "--die-with-parent", "--new-session", "--clearenv", "--setenv", "PATH", "/usr/bin", "--setenv", "JOBS", str(jobs),
               "--setenv", "OVERRIDE", os.environ.get("OVERRIDE", ""),
               "--ro-bind", "/nix/store", "/nix/store", "--ro-bind", usr, "/usr", "--symlink", "usr/bin", "/bin", "--symlink", "usr/bin", "/sbin", "--symlink", "usr/lib", "/lib",
               "--ro-bind", root / "etc", "/etc", "--ro-bind", root / "aports", "/aports", "--setenv", "REPO", info[name]["repo"], "--setenv", "NAME", name, "--ro-bind", dl, "/dl", "--ro-bind", here, "/survey", "--bind", w / "work", "/work", "--bind", w / "tmp", "/tmp",
               "--proc", "/proc", "--dev", "/dev", "--chdir", "/work", "bash", "/survey/sandbox.sh"]
        with open(out / "log", "wb") as log:
            p = subprocess.Popen(cmd, stdout=log, stderr=log, stdin=subprocess.DEVNULL)
            try: code = p.wait(limit)
            except subprocess.TimeoutExpired: p.kill(); p.wait(); code = "timeout"
        ph = w / "work/phase"; r["phase"] = ph.read_text().strip() if ph.exists() else "start"
        r.update(code=code, ok=code == 0 and r["phase"] == "done")
        if r["ok"]:
            (out / "pkg").mkdir()
            for d in (w / "work/pkg").iterdir(): shutil.copytree(d, out / "pkg", symlinks=True, dirs_exist_ok=True, ignore_dangling_symlinks=True)
            r.update(kinds(out / "pkg")); (out / "ok").touch()
        else:
            for f in ("config.log", "meson-log.txt", "CMakeConfigureLog.yaml"):
                for i, c in enumerate(sorted((w / "work/src").rglob(f), key=lambda c: len(c.parts))[:2]): shutil.copy(c, out / f"{i}-{f}")
    r["seconds"] = round(time.time() - start, 1); (out / "result.json").write_text(json.dumps(r))
    if not os.environ.get("KEEP"): subprocess.run(["chmod", "-R", "u+w", w]); shutil.rmtree(w, ignore_errors=True)
    print(time.strftime("%H:%M:%S"), "ok  " if r["ok"] else "FAIL", name, r["phase"], r["seconds"], flush=True)

todo = only or [n for n in top + data["helpers"] if not (res / n / "result.json").exists()]
want = set(todo); rank = {n: i for i, n in enumerate(top + data["helpers"])}; users = {}
for n in info:
    for d in closure(n, []): users.setdefault(d, []).append(rank[n])
prio = lambda n: min([rank[n]] + users.get(n, []))
done, running = set(), {}
with cf.ThreadPoolExecutor(workers) as pool, cf.ThreadPoolExecutor(12) as net:
    prefetch = [net.submit(fetch, n) for n in sorted(want, key=prio)]
    while want or running:
        # A dependency cycle, as freetype and harfbuzz have, must not stall the queue.
        ready = [n for n in want if not (set(info[n]["needs"]) & (want | set(running.values())) - {n})]
        if not ready and not running: ready = sorted(want, key=prio)[:1]
        for n in sorted(ready, key=prio)[: workers - len(running)]:
            want.discard(n); running[pool.submit(build, n)] = n
        finished, _ = cf.wait(running, return_when=cf.FIRST_COMPLETED)
        for f in finished:
            n = running.pop(f)
            if f.exception(): print("BROKEN", n, repr(f.exception()), flush=True)
