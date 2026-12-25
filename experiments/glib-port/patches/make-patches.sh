# Writes the recipe's GLib patches from the scripts here.
B=$(cd "$(dirname "$0")" && pwd); P=${1:-~/workspace/glib/packages/lowland/src/pkgs/glib/patches}; cd /tmp/src/glib-2.90.3
git checkout -q glib/g*.c gobject/g*.c gio/g*.c && cp $B/gwasm.h glib/ && python3 $B/callsites.py && python3 $B/signals.py && python3 $B/spawn.py && python3 $B/mapped.py
git add -N glib/gwasm.h
hdr() { cat; echo; }
hdr > $P/function-types.patch <<'E'
Call callbacks as what they are.

GLib asks a platform to let a function be called through a pointer of another
type: with more arguments than it takes, with fewer, or for a result it doesn't
have (docs/toolchain-requirements.md). WebAssembly traps instead. GLib will not
do without this (https://gitlab.gnome.org/GNOME/glib/-/issues/3670), and most
programs that use it rely on it too. So where GLib calls callbacks that are
often of another type, find out a function's type first. For signals, libffi
does that, so let it call all their handlers.

E
git diff --no-ext-diff --no-color -- glib gobject gio ':!glib/tests' ':!gio/tests' ':!glib/gspawn-posix.c' ':!gio/gtestdbus.c' ':!glib/gmappedfile.c' | grep -v '^index \|^diff --git\|^new file' >> $P/function-types.patch
hdr > $P/spawn-clone.patch <<'E'
Start programs without fork(), which WebAssembly can't have.

A child that needs more than posix_spawn() does runs GLib's own code in a
function that clone() calls, so all of g_spawn works: child_setup, closing file
descriptors, and scripts without a #! line. Other uses of fork() fail: the
debugger's stack trace, g_test_trap_fork(), and the process that stops the bus
of g_test_dbus_up() after a crash.

E
git diff --no-ext-diff --no-color -- glib/gspawn-posix.c gio/gtestdbus.c | grep -v '^index \|^diff --git' >> $P/spawn-clone.patch
hdr > $P/mapped-file-read.patch <<'E'
Read a file into memory where there is no mmap().

GMappedFile's mappings are private, so a copy is as good. Without this it can't
open any file.

E
git diff --no-ext-diff --no-color -- glib/gmappedfile.c | grep -v '^index \|^diff --git' >> $P/mapped-file-read.patch
git reset -q
wc -l $P/*.patch; for f in $P/*.patch; do echo "$(basename $f): +$(grep -c '^+[^+]' $f) -$(grep -c '^-[^-]' $f)"; done
