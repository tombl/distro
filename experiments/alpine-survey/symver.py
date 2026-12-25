"""Compiles again through assembly text, without .symver lines, as if the assembler ignored that directive."""
import os, subprocess, sys, tempfile
driver, args = sys.argv[1], sys.argv[2:]; out = None; new = []; src = None; it = iter(args)
for a in it:
    if a == "-o": out = next(it)
    elif a == "-c": new.append("-S")
    else:
        if a.endswith((".c", ".cc", ".cpp")): src = a
        new.append(a)
out = out or os.path.splitext(os.path.basename(src))[0] + ".o"
cfg = "--config=/usr/share/survey/wasm32-unknown-linux-musl.cfg"
with tempfile.TemporaryDirectory() as t:
    s = f"{t}/x.s"
    if r := subprocess.run([driver, cfg, *new, "-fno-integrated-as", "-o", s]).returncode: sys.exit(r)
    text = open(s, encoding="latin-1").read().split("\n")
    open(s, "w", encoding="latin-1").write("\n".join(l for l in text if ".symver" not in l))
    sys.exit(subprocess.run([driver, cfg, "-c", s, "-o", out]).returncode)
