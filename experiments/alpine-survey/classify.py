#!/usr/bin/env python3
"""Names the first real cause of each failure that run.py recorded.

usage: classify.py ROOT [TAG] > classes.json
"""
import json, pathlib, re, sys

root = pathlib.Path(sys.argv[1]); tag = sys.argv[2] if len(sys.argv) > 2 else "base"
info = json.loads((root / "meta/packages.json").read_text())["info"]
ERROR = re.compile(r"(Cannot use the installed|Unable to determine|\berror:|^ERROR|\bERROR:|FATAL|fatal:|undefined symbol|not found|No such file|cannot |Cannot |Can't |CMake Error|Could NOT|command not found|Exec format|not supported|unsupported|Unknown |unrecognized|\*\*\* |Traceback|does not apply|Error \d+$)", re.I)
NOISE = re.compile(r"Update the VERSION|Performing Test|-print-multi|-V' is missing|no input files|unknown argument '-(qversion|version)|^(checking|--|Checking|configure: (WARNING|loading|creating)|libtool: (warning|link|compile)|Run-time dep|Program |Library |Has header|Compiler for|Fetching|\s*\|)|[Ww]arning|WARN|ignoring|\.\.\. |\(cached\)|Werror|optional|--error|error\.[choS]|-error|error-|errors? +:")
FORK = r"v?fork|forkpty|daemon|clone3?|__fork|pthread_atfork"
MMAP = r"mmap(64)?|munmap|mprotect|mremap|madvise|msync|mlock(all)?|munlock(all)?|MAP_\w+|PROT_\w+|MS_\w+|MADV_\w+|MREMAP_\w+|shm_open|posix_madvise|mincore|memfd_create"
DL = r"dl(open|sym|close|error|addr|info|iterate_phdr|_iterate_phdr)|RTLD_\w+|Dl_info"
CTX = r"[gs]etcontext|makecontext|swapcontext|ucontext_t"

def mmap_kind(text):
    """What the call that failed asks of mmap, read from the source line the compiler quotes."""
    if re.search(r"PROT_EXEC", text): return "exec mapping"
    if re.search(r"MAP_SHARED|shm_open|MS_", text): return "file or shared mmap"
    if re.search(r"MAP_ANON", text): return "anonymous mmap"
    if re.search(r"mprotect|mlock|munlock|madvise", text) and not re.search(r"\bmmap", text): return "mprotect, mlock or madvise"
    return "file or shared mmap"

def classify(r, text):
    if r["phase"] == "fetch": return "no source", r["error"]
    if r["phase"] == "native": return "calls gcc by name", " ".join(r["elf"][:3]) or "archives of x86 objects"
    text = text.replace("‘", "'").replace("’", "'")
    lines = text.splitlines()
    start = max((i for i, l in enumerate(lines) if l.startswith(">>> PHASE ")), default=0)
    seen = [(i, l) for i, l in enumerate(lines[start:], start) if ERROR.search(l) and not NOISE.search(l)]
    if r.get("code") == "timeout" and not seen: return "timeout", lines[-1] if lines else ""
    for i, l in seen:
        ctx = "\n".join(lines[max(0, i - 3): i + 12]); near = "\n".join(lines[i: i + 60])
        if re.search(r"\.a\(.*undefined symbol: (?!fork|mmap|dl)", l): return "static link misses a library", l
        if "COMPILER_AR-NOTFOUND" in l or "COMPILER_RANLIB-NOTFOUND" in l: return "toolchain option", l
        if re.search(r"requires changing an RPATH", " ".join(lines[i:i+7])): return "toolchain option", "CMake: The install of the target requires changing an RPATH"
        if re.search(r"Symbol versioning is not", l): return "assembly", l
        if re.search(r"needs to know about your machine|Unable to determine architecture|Unknown ELF machine", l): return "no port for wasm32", l
        if re.search(r"when cross compiling|Cannot use the installed version|--with-build-python|--with-cross-build", l): return "cannot cross-compile", l
        if re.search(r"library was not found", l): return "missing dependency", l
        if re.search(r"emscripten", l): return "no port for wasm32", l
        if re.search(r"is missing, either", l): return "missing dependency", l
        if m := re.search(r"undeclared (?:function|identifier) '(\w+)'|undefined symbol: (\S+)|unknown type name '(\w+)'|use of undeclared (?:identifier|library function) '(\w+)'|call to undeclared library function '(\w+)'|incomplete .*type '(?:struct )?(\w+)'|no member named '(\w+)' in", l):
            s = next(g for g in m.groups() if g)
            if re.fullmatch(FORK, s): return "fork", l
            if re.fullmatch(MMAP, s): return mmap_kind(near), l
            if re.fullmatch(DL, s): return "dlopen", l
            if re.fullmatch(CTX, s): return "missing libc function", l
            if "undefined symbol" in l and re.search(r"-shared|\.so\b", "\n".join(lines[max(0, i - 25): i + 30])): return "shared library", l
            if "undefined symbol" in l and s in ("malloc", "free", "memcpy", "strlen", "calloc", "memset", "printf", "stderr"): return "shared library", l
            return "missing libc function", l
        if re.search(r"unsupported option|unknown argument|unknown argument:|argument unused|unsupported target|unsupported argument|unknown attribute|invalid value .* in", l): return "toolchain option", l
        if re.search(r"non-PIC static library|relocation R_WASM|recompile with -fPIC|creating shared libraries|-shared", l): return "shared library", l
        if re.search(r"<inline asm>|unknown directive|invalid instruction|invalid operand|[^ ]\.[sS]:\d|unknown register|couldn't allocate|invalid (output|input) constraint|unknown use of instruction mnemonic", l): return "assembly", l
        if re.search(r"incompatible (function )?pointer types|conflicting types|signature mismatch", l): return "wrong function type", l
        if m := re.search(r"fatal error: '([^']+)' file not found|cannot find '([^']+\.h)'", l): return header(r, m[1] or m[2]), l
        if m := re.search(r"unable to find library -l(\S+)|cannot find -l(\S+)", l): return "toolchain option" if (m[1] or m[2]) in ("gcc", "gcc_s", "gcc_eh", "atomic", "stdc++") else "missing dependency", l
        if re.search(r"Package requirements|Dependency .*not found|Could NOT find|Couldn't find|\.pc not found|file not available|not available$|could not find|is needed|is required|package '[^']+'.*not found|Package '[^']+'|not found \(tried|required .* not found|requires |not installed|--atleast-version|No package|missing required|dependencies? .*(missing|not)|Dependency lookup|you need|please install|library .* (not found|missing)|does not exist|-l\w+ ", l, re.I): return "missing dependency", l
        if re.search(r"run test program while cross|cross(ing)?.?compil|Exec format|cannot execute|cannot run|not executable|can't be run|exe.?wrapper", l, re.I): return "cannot cross-compile", l
        if re.search(r"\.so[.\d]*(:|'| )", l) and re.search(r"No such|cannot stat|not found", l): return "shared library", l
        if re.search(r"rchitecture|unknown machine|[Uu]nsupported (cpu|platform|system|host|arch)|not supported|unknown (cpu|target|host|system)|#error", l): return "no port for wasm32", l
        if re.search(r"command not found|Program .* not found", l): return "tool missing here", l
        if re.search(r"No such file", l) and re.search(r"/usr/(lib|include|share)", l): return "missing dependency", l
        if re.search(r": error: ", l): return "other compile error", l
        if re.search(r"^configure: error|^ERROR|ERROR:|CMake Error", l): return "configure, other", l + (" " + lines[i + 1] if i + 1 < len(lines) else "")
    if r.get("code") == "timeout": return "timeout", lines[-1]
    return "unclassified", seen[0][1] if seen else (lines[-1] if lines else "")

LIBC = re.compile(r"^(sys/|bits/|asm/|ucontext|execinfo|error\.h|obstack|fts\.h|argp|gnu/|linux/|net/|netinet/|libintl|dlfcn|cpuid|emmintrin|x86intrin|immintrin|arm_neon)")
def header(r, h):
    if h == "sys/mman.h": return "file or shared mmap"
    if re.match(r"(cpuid|[a-z]mmintrin|x86intrin|immintrin|arm_)", h): return "assembly"
    return "missing libc header" if LIBC.match(h) else "missing dependency"

# First errors that mislead, read by hand: what stops these is something else.
HAND = {
    "bash": ("cannot cross-compile", "a helper for the build machine includes the target's config.h"),
    "libdaemon": ("cannot cross-compile", "configure runs a test for setpgrp"), "libxkbcommon": ("cannot cross-compile", "meson runs a test program"),
    "psmisc": ("cannot cross-compile", "configure cannot run its malloc(0) test, and links a replacement it does not have"),
    "iproute2": ("calls gcc by name", "its Makefile sets CC := gcc"), "lerc": ("calls gcc by name", "links with the build machine's compiler"),
    "eudev": ("file or shared mmap", "configure requires mmap()"), "lvm2": ("file or shared mmap", "configure requires mmap()"),
    "libpipeline": ("fork", "configure requires fork()"), "grep": ("no port for wasm32", "gnulib's stack overflow handler"), "diffutils": ("no port for wasm32", "gnulib's stack overflow handler"),
    "procps-ng": ("missing dependency", "-lintl"), "aspell": ("missing dependency", "-lintl"), "avahi": ("missing dependency", "-lintl"),
    "aom": ("toolchain option", "CMake: The install of the target requires changing an RPATH"),
    "json-c": ("clang's warnings with -Werror", "an unused variable in a test"), "bind": ("dlopen", "configure refuses a static build"), "sudo": ("anonymous mmap", "mmap_alloc.c"),
    "gettext": ("harness", "autopoint"), "libunistring": ("harness", "time limit"), "snappy": ("harness", "static and shared options clash"), "protobuf": ("harness", "fetches at build time"), "nspr": ("harness", "its build tool nsinstall"),
}
if __name__ == "__main__":
    out = {}
    for f in sorted((root / "res" / tag).glob("*/result.json")):
        r = json.loads(f.read_text()); n = r["name"]
        c, e = ("ok", "") if r["ok"] or (f.parent / "ok").exists() else classify(r, (f.parent / "log").read_text(errors="replace") if (f.parent / "log").exists() else "")
        if c != "ok" and n in HAND and tag == "base": c, e = HAND[n]
        out[n] = dict(cls=c, evidence=e.strip()[:300], phase=r["phase"], missing=r["missing"], seconds=r["seconds"], wasm=len(r.get("wasm", [])), elf=len(r.get("elf", [])), elf_archives=r.get("elf_archives", 0), archives=r.get("archives", 0))
    json.dump(out, sys.stdout, indent=1)
