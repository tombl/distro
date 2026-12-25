#!/usr/bin/env python3
"""Ranks Alpine's C and C++ source packages by Debian popcon installs.

usage: select.py META APORTS COUNT > packages.json
"""
import collections, gzip, json, pathlib, re, subprocess, sys

meta, aports, count = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2]), int(sys.argv[3])

# Too big for the time limit, or the thing being tested.
SKIP = {
    "chromium", "firefox", "firefox-esr", "thunderbird", "libreoffice", "webkit2gtk", "webkit2gtk-4.1", "webkit2gtk-6.0",
    "qt6-qtwebengine", "qt5-qtwebengine", "gcc", "musl", "linux-lts", "linux-headers", "linux-firmware", "build-base", "discover", "isl25", "intel-media-driver", "nvidia-src",
    "alpine-base", "nodejs", "nodejs-current", "openjdk8", "mesa", "binutils", "gdb", "qemu", "grub", "syslinux", "libc-dev", "boost1.84",
}
SKIP_RE = re.compile(r"^(llvm|clang|lld|gcc|openjdk|rust|ghc|qt5-|qt6-|k[a-z]+-frameworks|postgresql1[0-7]$|lua5\.[123]|php8)")
# Alpine origin -> Debian source, where names differ beyond spelling.
ALIAS = {
    "glib": "glib2.0", "gtk+3.0": "gtk+3.0", "gtk4.0": "gtk4", "gtk+2.0": "gtk+2.0", "python3": "python3-defaults", "perl": "perl", "sqlite": "sqlite3",
    "gnupg": "gnupg2", "openssh": "openssh", "procps-ng": "procps", "libjpeg-turbo": "libjpeg-turbo", "libx11": "libx11",
    "pcre2": "pcre2", "pcre": "pcre3", "zlib": "zlib", "bzip2": "bzip2", "xz": "xz-utils", "lz4": "lz4", "zstd": "libzstd",
    "gnutls": "gnutls28", "nettle": "nettle", "gmp": "gmp", "eudev": "systemd", "krb5": "krb5", "libffi": "libffi", "expat": "expat",
    "libpng": "libpng1.6", "freetype": "freetype", "libxml2": "libxml2", "linux-pam": "pam", "shadow": "shadow", "iproute2": "iproute2",
    "newt": "newt", "slang": "slang2", "db": "db5.3", "gdbm": "gdbm", "bash": "bash", "cups": "cups", "tiff": "tiff", "imagemagick": "imagemagick",
    "ffmpeg": "ffmpeg", "x264": "x264", "x265": "x265", "libvpx": "libvpx", "icu": "icu", "boost1.89": "boost1.88", "gettext": "gettext",
    "libcap": "libcap2", "cyrus-sasl": "cyrus-sasl2", "openldap": "openldap", "lcms2": "lcms2", "libarchive": "libarchive",
    "nghttp2": "nghttp2", "nghttp3": "nghttp3", "ngtcp2": "ngtcp2", "wpa_supplicant": "wpa", "ncurses": "ncurses", "readline": "readline",
    "acl": "acl", "attr": "attr", "keyutils": "keyutils", "libedit": "libedit", "libtirpc": "libtirpc", "libnsl": "libnsl", "e2fsprogs": "e2fsprogs",
    "openjpeg": "openjpeg2", "libwebp": "libwebp", "openexr": "openexr", "imath": "imath", "brotli": "brotli", "gstreamer": "gstreamer1.0",
    "gst-plugins-base": "gst-plugins-base1.0", "gst-plugins-good": "gst-plugins-good1.0", "gst-plugins-bad": "gst-plugins-bad1.0", "sdl2": "libsdl2", "sdl3": "libsdl3",
    "tcl": "tcl8.6", "tk": "tk8.6", "lua5.4": "lua5.4", "ruby": "ruby3.3", "apache2": "apache2", "mariadb": "mariadb", "postgresql18": "postgresql-18",
    "talloc": "talloc", "tdb": "tdb", "tevent": "tevent", "ldb": "ldb", "unbound": "unbound", "bind": "bind9", "libuv": "libuv1", "c-ares": "c-ares",
    "coreutils": "coreutils", "findutils": "findutils", "mpc1": "mpclib3", "mpfr4": "mpfr4", "isl26": "isl", "flex": "flex", "bison": "bison",
    "libbz2": "bzip2", "util-linux": "util-linux", "kmod": "kmod", "libseccomp": "libseccomp", "gpgme": "gpgme1.0", "wget": "wget", "nspr": "nspr", "nss": "nss",
    "cairo": "cairo", "pango": "pango1.0", "harfbuzz": "harfbuzz", "at-spi2-core": "at-spi2-core", "gdk-pixbuf": "gdk-pixbuf", "libdrm": "libdrm",
    "vim": "vim", "nano": "nano", "poppler": "poppler", "ghostscript": "ghostscript", "aspell": "aspell", "hunspell": "hunspell", "protobuf": "protobuf", "protobuf-c": "protobuf-c",
    "file": "file", "p11-kit": "p11-kit", "libsecret": "libsecret", "fuse3": "fuse3", "fuse": "fuse", "lvm2": "lvm2", "cryptsetup": "cryptsetup", "alsa-lib": "alsa-lib",
    "pulseaudio": "pulseaudio", "pipewire": "pipewire", "bluez": "bluez", "networkmanager": "network-manager", "wayland": "wayland", "samba": "samba", "logrotate": "logrotate",
}

pop = {}
opener = gzip.open(meta / "popmax.gz", "rt", errors="replace")
for line in opener:
    f = line.split()
    if len(f) < 7 or not f[0].isdigit() or not f[2].isdigit():
        continue
    pop[f[1]] = int(f[2])
norm = lambda s: re.sub(r"[^a-z+]", "", re.sub(r"[-.]?\d[\d.]*$", "", s.lower()).removeprefix("lib"))
by_norm = collections.defaultdict(int)
for name, n in pop.items():
    by_norm[norm(name)] = max(by_norm[norm(name)], n)

pkgs, provides, origin = {}, {}, {}
for repo in ("main", "community"):
    for block in (meta / repo / "APKINDEX").read_text().split("\n\n"):
        f = dict(l.split(":", 1) for l in block.splitlines() if ":" in l)
        if "P" not in f:
            continue
        name, o = f["P"], f.get("o", f["P"])
        origin[name] = o
        for p in f.get("p", "").split():
            provides.setdefault(re.split(r"[=<>~]", p)[0], name)
        pkgs[name] = dict(repo=repo, origin=o, deps=[re.split(r"[=<>~]", d)[0] for d in f.get("D", "").split() if d[0] != "!"])

def owner(dep):
    dep = re.split(r"[=<>~]", dep)[0]
    if dep in origin:
        return origin[dep]
    return origin.get(provides.get(dep, ""), None)

# What each origin's build asks for, evaluated by a shell as abuild would, without a network.
DUMP = r"""
_path=$1; _origin=${1%/APKBUILD}
CARCH=x86_64 CBUILD=x86_64-alpine-linux-musl CHOST=$CBUILD CTARGET=$CBUILD
. "./$_path" >/dev/null 2>&1
printf 'PKG\t%s\t%s\t%s\t%s\t%s\n' "$_origin" "$(echo $pkgver)" "$(echo $arch)" "$(echo $makedepends $makedepends_build $makedepends_host $depends_dev)" "$(echo $source)"
"""
cache = meta / "aports.tsv"
if not cache.exists():
    cache.write_text(subprocess.run(
        ["bwrap", "--ro-bind", "/", "/", "--tmpfs", "/home", "--dev", "/dev", "--unshare-all", "--chdir", str(aports), "sh", "-c",
         'printf "%s\\0" main/*/APKBUILD community/*/APKBUILD | xargs -0 -P6 -n1 bash -c "$0" -', DUMP],
        stdout=subprocess.PIPE, stdin=subprocess.DEVNULL, text=True).stdout)
dump = cache.read_text()

info = {}
for line in dump.splitlines():
    f = line.split("\t")[1:]
    if len(f) != 5:
        continue
    repo, name = f[0].split("/")
    if name in info:
        continue
    info[name] = dict(name=name, repo=repo, version=f[1], arch=f[2], makedepends=[d for d in f[3].split() if d[0] != "!"], source=f[4].split())

for i in info.values():
    i["build_origins"] = sorted({o for d in i["makedepends"] if (o := owner(d)) and o != i["name"]})
rdeps = collections.defaultdict(set)
for i in info.values():
    for o in i["build_origins"]:
        rdeps[o].add(i["name"])
runtime = collections.defaultdict(set)
for name, p in pkgs.items():
    for d in p["deps"]:
        o = owner(d)
        if o and o != p["origin"]:
            runtime[o].add(p["origin"])

OTHER = re.compile(r"^(go|cargo|rust|cargo-.*|ghc|cabal|openjdk.*|java-.*|ocaml|dune|npm|yarn|erlang.*|elixir|zig|composer|crystal|fpc|gfortran|gcc-go|ldc|dmd|cbindgen)$")
def candidate(i):
    n = i["name"]
    if n in SKIP or SKIP_RE.search(n) or "noarch" in i["arch"] or not i["arch"] or not i["source"]:
        return False
    if n.startswith(("py3-", "perl-", "lua-", "ruby-", "font-", "ocaml-", "php")):
        return False
    return not any(OTHER.match(d) for d in i["makedepends"]) or n in ("python3", "perl", "git", "cmake", "glib", "librsvg-no")
for i in info.values():
    n = i["name"]
    p = pop.get(ALIAS[n], 0) if n in ALIAS else pop.get(n) or by_norm.get(norm(n), 0) if len(norm(n)) > 2 else pop.get(n, 0)
    i["popcon"] = p
    i["dependents"] = len(rdeps[n] | runtime[n])
ranked = sorted((i for i in info.values() if candidate(i) and i["popcon"]), key=lambda i: -i["popcon"])
top = [i["name"] for i in ranked[:count]]

# Dependencies to build first: every direct one, and what those need if it is
# only data or several of them share it. The tools are the build machine's.
TOOLS = re.compile(r"^(meson|samurai|cmake|autoconf|automake|libtool|m4|bison|flex|texinfo|xmlto|doxygen|nasm|yasm|musl|help2man|gtk-doc|gi-docgen"
    r"|docbook.*|asciidoc.*|gperf|gettext-tiny|gawk|graphviz|po4a|scdoc|swig|itstool|intltool|pkgconf|mandoc|sassc|rrdtool|muon|ed|valgrind|chrpath|triehash"
    r"|gobject-introspection|python3|perl|perl-.*|py3-.*|qt[56]-.*|k[a-z0-9]+-?frameworks|go|cargo|rust|vala|boost.*|nodejs|ruby|git|bash|bash-completion|patch|file|wget|curl|groff|tar|findutils|diffutils|coreutils|sed|grep|rsync|unzip|openjdk.*|gyp|linux-headers"
    r"|kio|kconfig|ki18n|karchive|extra-cmake-modules|heimdal|sanlock|apparmor|nfs-utils|fwupd|flatpak|appstream|gradle|maven)$")
def needs(n):
    return [o for o in info[n]["build_origins"] if o in info and not TOOLS.match(o) and not (o in SKIP or SKIP_RE.search(o))]
direct = {o for n in top for o in needs(n)} - set(top)
second = collections.Counter(o for n in direct for o in needs(n))
helpers = direct | {o for o, c in second.items() if c >= 2 or "noarch" in info[o]["arch"]} - set(top)
chosen = set(top) | helpers
for n in chosen:
    info[n]["needs"] = [o for o in needs(n) if o in chosen]
json.dump(dict(top=top, helpers=sorted(helpers), info={n: info[n] for n in chosen}), sys.stdout)
print(f"{len(info)} source packages, {len(ranked)} C or C++ with a popcon match, {len(top)} chosen, {len(helpers)} helpers", file=sys.stderr)
print("least popular:", ranked[count - 1]["popcon"], file=sys.stderr)
print(" ".join(top), "\n\nHELPERS", " ".join(sorted(helpers)), file=sys.stderr)
