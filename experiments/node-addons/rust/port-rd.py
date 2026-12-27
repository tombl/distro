# Applies the ports to rolldown's vendored crates: the wasm rule, our patches, and no file checksums.
import json, os, re, subprocess, sys
B = "/work/src"; V = B + "/rdv"
rule = [(re.compile(r'target_family = (\\?)"wasm\\?"'), r'all(target_family = \1"wasm\1", not(target_os = \1"linux\1"))'), (re.compile(r'target_arch = (\\?)"wasm32\\?"'), r'all(target_arch = \1"wasm32\1", not(target_os = \1"linux\1"))')]
skip = re.compile(r"^(windows|wasm-bindgen|js-sys|wasi|libc-|linux-raw-sys|rustix-|compiler_builtins|dlmalloc|memchr|simdutf8|vsimd|base64-simd|blake3|zlib-rs|crc32fast|simd-|escape-simd|std_detect)")
n = 0
def port(root):
    global n
    for d, _, fs in os.walk(root):
        for f in fs:
            if not (f.endswith(".rs") or f == "Cargo.toml"): continue
            p = os.path.join(d, f)
            try: s = open(p).read()
            except UnicodeDecodeError: continue
            t = s
            for a, b in rule: t = a.sub(b, t)
            if t != s: open(p, "w").write(t); n += 1
for c in os.listdir(V):
    p = f"{V}/{c}"; k = p + "/.cargo-checksum.json"
    if os.path.exists(k): j = json.load(open(k)); j["files"] = {}; json.dump(j, open(k, "w"))
    if not skip.match(c): port(p)
port(B + "/rd/crates"); print(n, "files")
P = B + "/std-patches/patches"
for c, ps in {"libc-0.2.192": ["libc"], "linux-raw-sys-0.12.1": ["linux-raw-sys"], "rustix-1.1.6": ["rustix"]}.items():
    for x in ps: print(c, x, subprocess.run(["patch", "-p1", "--no-backup-if-mismatch", "-d", f"{V}/{c}", "-i", f"{P}/{x}.patch"], capture_output=True, text=True).stdout[-300:])
