#!/usr/bin/env python3
"""Builds the packages select.py chose, dependencies first, with Alpine's own build scripts.

usage: run.py ROOT [NAME...]    (names: only those, again)
Environment: WORKERS, JOBS, LIMIT (seconds for each), TAG (a separate result set), USE (result set for dependencies)
"""
import concurrent.futures as cf, collections, hashlib, json, os, pathlib, re, shutil, signal, subprocess, sys, threading, time, urllib.request

root = pathlib.Path(sys.argv[1]).resolve(); only = sys.argv[2:]
here = pathlib.Path(__file__).resolve().parent
tag = os.environ.get("TAG", "base"); extra_tag = os.environ.get("USE", "base")
workers, jobs, limit = (int(os.environ.get(k, d)) for k, d in (("WORKERS", 7), ("JOBS", 2), ("LIMIT", 300)))
data = json.loads((root / "meta/packages.json").read_text()); info = data["info"]; top = data["top"]
res, work, dl = root / "res" / tag, root / "work" / tag, root / "dl"
for d in (res, work, dl): d.mkdir(parents=True, exist_ok=True)
sys.path.insert(0, str(here)); import classify
# What a second try changes, to see what lies beneath a first cause that these would remove, and to have something for dependents to build on.
HOPELESS = {"missing dependency", "timeout", "no port for wasm32", "tool missing here", "ok"}
ALL_FIXES = "flags symver shared gccname predef"
MIRROR = "https://distfiles.alpinelinux.org/distfiles/v3.23/"

def rewrite(text):
    """Static instead of shared, and no introspection, which runs what it builds. Nothing here is about a program."""
    for a, b in (
        (r"--disable-static\b", "--enable-static"), (r"--enable-shared\b(?!=)", "--disable-shared"), (r"--with-shared\b", "--without-shared"),
        (r"(--default-library[= ]|-Ddefault_library=)(shared|both)", r"\1static"), (r"(BUILD_SHARED_LIBS(?::BOOL)?)=[A-Za-z0-9\"]+", r"\1=OFF"),
        (r"-ffat-lto-objects|-flto=auto|-flto=thin|-flto\b", ""), (r"-Db_lto=true", "-Db_lto=false"), (r"(INTERPROCEDURAL_OPTIMIZATION(?::BOOL)?)=\w+", r"\1=OFF"),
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
    for t in dict.fromkeys(("override", tag, extra_tag, "fix-sdk", "fix-recipe", "beneath")):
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
                    if re.search(r"\.so[.\d]*$", f):
                        # The archive that shared.py made, unless there is a real one.
                        p = os.path.join(dirpath, f); f = re.sub(r"\.so[.\d]*$", ".a", f)
                        if os.path.islink(p) or os.path.exists(os.path.join(dirpath, f)) or (to / f).exists() or open(p, "rb").read(8) != b"!<arch>\n": continue
                        os.link(p, to / f); continue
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

def libc_facts():
    names = set(subprocess.run([root / "base-usr/bin/nm", "--defined-only", "--format=posix", *(root / "base-usr/lib" / l for l in ("libc.a", "libm.a"))], capture_output=True, text=True).stdout.split())
    heads = {re.sub(r"\W", "_", str(p.relative_to(root / "base-usr/include"))) for p in (root / "base-usr/include").rglob("*.h")}
    return names, heads
LIBC, HEADERS = libc_facts()
seen, lock = collections.defaultdict(collections.Counter), threading.Lock()
def harvest(logs):
    """Keeps configure's answers about the platform for later packages. Not about programs, flags or other libraries."""
    with lock:
        for log in logs:
            for k, v in re.findall(r"^((?:ac|gl|gt|lt|am)_cv_\w+)=(.*)$", log.read_text(errors="replace").partition("## Cache variables. ##")[2], re.M):
                v = v.strip("'")
                if re.search(r"_env_|_prog|_cv_c_|_path|_lib_|_search|_env|pkg|PKG|_use|CFLAGS|CXXFLAGS|_dir|_option|host|build|target|warn|decl|member|visibility|_libs|_lib$|ltlib|_exeext|_objext|version", k) or "conftest" in v: continue
                if m := re.match(r"ac_cv_func_(\w+)$", k):
                    if v == "yes" and m[1] not in LIBC: continue
                    if v == "no" and m[1] in LIBC and not re.search("fork|mmap|dlopen|sigaltstack", m[1]): continue
                    if v not in ("yes", "no"): continue
                elif m := re.match(r"ac_cv_header_(\w+)$", k):
                    if v == "yes" and m[1] not in HEADERS and not k.endswith(("stdc", "time", "tty_ptr", "stat_broken")): continue
                    if v == "no" and m[1] in HEADERS: continue
                    if v == "no" and not re.match("(sys|net|netinet|linux|bits|asm)_", m[1]): continue
                elif not re.match("(gl|gt|lt)_cv_|ac_cv_sizeof_", k): continue
                seen[k][v] += 1
        site = [f': "${{{k}={v}}}"' for k, c in sorted(seen.items()) if len(c) == 1 for v in c if (v != "no" or sum(c.values()) > (3 if k.startswith("ac_cv_func") else 1)) and not re.search(r"[\"$`\\]", v)]
        new = root / "cache.site.new"; new.write_text("\n".join(site) + "\n"); new.rename(root / "cache.site")

def build(name, beneath=False):
    res, work = (root / d / ("beneath" if beneath else tag) for d in ("res", "work")); work.mkdir(parents=True, exist_ok=True)
    fixes = ALL_FIXES if beneath else os.environ.get("LW_FIX", "").replace(",", " ")
    out = res / name; shutil.rmtree(out, ignore_errors=True); out.mkdir(parents=True)
    w = work / name; shutil.rmtree(w, ignore_errors=True); w.mkdir(); start = time.time()
    r = dict(name=name, needs=closure(name, []))
    r["missing"] = [d for d in r["needs"] if not fragment(d)]
    if e := fetch(name): r.update(ok=False, phase="fetch", error=e)
    else:
        aport = root / "aports" / info[name]["repo"] / name; usr = w / "usr"
        subprocess.run(["cp", "-al", root / ("base-usr-stub" if beneath or os.environ.get("STUB") else "base-usr-fix" if fixes else "base-usr"), usr], check=True)
        for d in r["needs"]:
            if f := fragment(d): merge_into(f, usr)
        (w / "work").mkdir(); (w / "work/APKBUILD").write_text(rewrite((aport / "APKBUILD").read_text())); (w / "tmp").mkdir()
        cmd = ["bwrap", "--unshare-all", "--die-with-parent", "--new-session", "--clearenv", "--setenv", "PATH", "/usr/bin", "--setenv", "JOBS", str(jobs),
               "--setenv", "LW_FIX", fixes, *([] if os.environ.get("NOCACHE") else ["--ro-bind", root / "cache.site", "/cache.site"]), "--setenv", "NINJA_K", os.environ.get("NINJA_K", ""), "--setenv", "OVERRIDE", os.environ.get("OVERRIDE", ""),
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
            r.update(kinds(out / "pkg"))
            # A build that calls gcc by name gets the build machine's, and "works".
            if r["elf"] or r["elf_archives"]: r.update(ok=False, phase="native")
            else: (out / "ok").touch()
        if True:
            for f in ("config.log", "meson-log.txt", "CMakeConfigureLog.yaml"):
                for i, c in enumerate(sorted((w / "work/src").rglob(f), key=lambda c: len(c.parts))[:2]): shutil.copy(c, out / f"{i}-{f}")
    if not fixes: harvest(out.glob("*-config.log"))
    r["seconds"] = round(time.time() - start, 1); (out / "result.json").write_text(json.dumps(r))
    if not os.environ.get("KEEP"): subprocess.run(["chmod", "-R", "u+w", w]); shutil.rmtree(w, ignore_errors=True)
    print(time.strftime("%H:%M:%S"), "  beneath" if beneath else "", "ok  " if r["ok"] else "FAIL", name, r["phase"], r["seconds"], flush=True)
    return r

def job(name):
    if os.environ.get("BENEATH"): return build(name, beneath=True)
    r = build(name)
    if r["ok"] or tag != "base" or r["phase"] in ("fetch", "unpack", "prepare"): return
    log = (res / name / "log").read_text(errors="replace")
    if classify.classify(r, log)[0] not in HOPELESS and users.get(name): build(name, beneath=True)

(root / "cache.site").touch(); harvest((root / "res" / "base").glob("*/*-config.log"))
def cause(name):
    r = json.loads((res / name / "result.json").read_text())
    return "ok" if r["ok"] else classify.classify(r, (res / name / "log").read_text(errors="replace") if (res / name / "log").exists() else "")[0]
def stale():
    """What failed for want of something that has been built since."""
    out = []
    for n in info:
        f = res / n / "result.json"
        if not f.exists() or (work / n).exists() or cause(n) not in ("missing dependency", "configure, other", "unclassified", "static link misses a library", "missing libc header", "timeout"): continue
        if any(fragment(d) for d in json.loads(f.read_text()).get("missing", [])): out.append(n)
    return out
def unlooked(): return [n for n in info if (res / n / "result.json").exists() and not (root / "res/beneath" / n / "result.json").exists() and not (root / "work/beneath" / n).exists() and cause(n) not in HOPELESS | {"no source"}]
if only == ["stale"]: only = stale() or sys.exit("none stale")
if only == ["unlooked"]: only = unlooked() or sys.exit("none unlooked")
if only: print("again:", *only, flush=True)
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
            want.discard(n); running[pool.submit(job, n)] = n
        finished, _ = cf.wait(running, return_when=cf.FIRST_COMPLETED)
        for f in finished:
            n = running.pop(f)
            if f.exception(): print("BROKEN", n, repr(f.exception()), flush=True)
