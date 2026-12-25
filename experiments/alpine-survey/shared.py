"""cc -shared as an archive: what a static-only platform could do for a build that insists on a shared library."""
import os, re, subprocess, sys, tempfile
driver, args = sys.argv[1], sys.argv[2:]; out = "a.out"; objs = []; srcs = []; flags = []; it = iter(args)
for a in it:
    if a == "-o": out = next(it)
    elif a.startswith("@"): it = iter([*open(a[1:]).read().split(), *it])
    elif a.endswith((".o", ".lo", ".a", ".obj")) and not a.startswith("-"): objs.append(a)
    elif a.endswith((".c", ".cc", ".cpp", ".cxx")) and not a.startswith("-"): srcs.append(a)
    elif a not in ("-shared", "-dynamiclib") and not a.startswith("-Wl,"): flags.append(a)
with tempfile.TemporaryDirectory() as t:
    for i, s in enumerate(srcs):
        o = f"{t}/{i}-{os.path.basename(s)}.o"
        if r := subprocess.run([driver, "--config=/usr/share/survey/wasm32-unknown-linux-musl.cfg", *[f for f in flags if not f.startswith("-l")], "-c", s, "-o", o]).returncode: sys.exit(r)
        objs.append(o)
    if os.path.lexists(out): os.unlink(out)
    code = subprocess.run(["wasm32-unknown-linux-musl-ar", "qcsL", out, *objs]).returncode
# The linker looks for -lx only as libx.a.
if m := re.match(r"(.*/)?(lib[^/]+?)\.so[.\d]*$", out):
    a = f"{m[1] or ''}{m[2]}.a"
    if not os.path.lexists(a): os.symlink(os.path.basename(out), a)
sys.exit(code)
