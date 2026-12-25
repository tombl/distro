# GLib and libffi port: test tools and results

What it took to test the libffi and GLib recipes, for anyone who checks or
repeats the numbers in #665 and #678. The recipes are on the branches
`packages/libffi`, `packages/glib`, `packages/json-glib`, `packages/irssi` and
`packages/mc`. Nothing here is part of the product, and CI doesn't run it.

The scripts ran on one machine and keep its paths:

| Path | What it holds |
| --- | --- |
| `~/workspace/glib` | A checkout of `packages/glib`, or of a branch on top of it. The `.ts` files import Lowland from it. |
| `/tmp/sdk` | The cross compiler: `nix build .#sdk -o /tmp/sdk` in that checkout. |
| `/tmp/dl` | The release archives that the `cross-*.sh` scripts unpack. |
| `/tmp/src/glib-2.90.3` | A Git checkout of GLib's tag `2.90.3`, with `patches/test-tree.diff` applied. |
| `/tmp/src/ffi` | libffi 3.8.3, with `patches/libffi-tree.diff` applied. |
| `/tmp/x` | The other programs' sources, unpacked. |
| `/tmp/sys`, `/tmp/gw`, `/tmp/gi` | What the scripts build: libraries, GLib's build tree, and GLib installed with its tests. |
| `/tmp/alpine/root` | The root of an Alpine 3.25.1 x86 mini system, for the native runs. |

Host Meson 1.13.1 needs the change on `meson/link-groups`, because wasm-ld has no
`--start-group`. Before you run a `.ts` file, load `suite/env.sh`, which names the
build store. Run one guest at a time on a machine with 8 GB.

## upstream: a bug in GLib's own test

`hook.md` explains it, and `hook-void-check.c` reproduces it without GLib's test
suite. Not reported upstream. Build it with GCC and with Clang and compare:

    cc -O0 hook-void-check.c $(pkg-config --cflags --libs glib-2.0) && ./a.out

## mc: keys that are lost while a command runs

mc drops keys that are typed while a command runs, on native Linux as in a guest.

| File | What it is for | Run |
| --- | --- | --- |
| `mc-native.py` | Types two commands into a native mc, with and without a pause. `x= None` means the second one was lost. | `python3 -I mc-native.py /usr/bin/mc /bin/dash /bin/bash` |
| `mc-lost.test.ts` | The same in a guest, with five timings. Read the `X=` lines: each case ends with mc still running, so Node reports it as failed. Needs `packages/mc`. | `node --test mc-lost.test.ts` |
| `mcdbg.ts` | Shows that libtool drops PCRE2 when it links mc, which is why the recipe sets `LIBS`. Needs `packages/mc`. | `node mcdbg.ts` |

## suite: the test suites

GLib in a guest, in this order:

    bash suite/cross-deps.sh     # libffi, zlib and PCRE2, into /tmp/sys
    bash patches/apply.sh        # patches GLib, and builds it if /tmp/gw exists
    bash suite/cross-glib.sh     # configures and builds GLib in /tmp/gw
    DESTDIR=/tmp/gi meson install -C /tmp/gw --no-rebuild
    bash suite/cross-dbus.sh     # a D-Bus daemon for the tests, into /tmp/gi
    . suite/env.sh
    CPUS=6 node suite/guest-tests.ts /tmp/gi /tmp/logs > /tmp/logs.txt
    python3 -I suite/compare.py /tmp/logs.txt

`/tmp/gi` also needs `/usr/share/mime`, Alpine's `/usr/share/zoneinfo`, and
`passwd`, `group`, `hosts` and `machine-id` in `/etc`. `guest-tests.ts` takes a
filter as its third argument, such as `'^hook\.test'`.

| File | What it is for |
| --- | --- |
| `guest-tests.ts` | Runs GLib's installed tests in a guest. Each output line has the exit status, name, passed, failed and skipped cases, and time. |
| `compare.py` | Compares that output with `results/native`. |
| `stream.ts` | Runs a shell script in a guest with host directories added: `PKGS=busybox CPUS=4 node stream.ts "$(cat SCRIPT)" DIR...` |
| `run-guest.ts` | Does the same, but prints the output at the end. |
| `build-pkgs.ts`, `extract.ts` | Build recipes by name, and write a built one to a directory. |
| `ffi-suite.sh`, `guest-ffi.sh` | Compile libffi's own tests into `/tmp/ft`, and run them with `stream.ts` and `/tmp/ft`. |
| `cross-apps.sh`, `cross-irssi.sh`, `cross-mc.sh` | Cross-compile json-glib, irssi and mc, for quick tries. |
| `guest-json-glib.sh` | Runs json-glib's own tests, with `/tmp/ji`. |
| `native.sh`, `native-test.sh`, `native-failing.sh` | Build GLib without the port's patches in the Alpine root, and run its tests and its separate "failing" group. Copy them to `/w` there and run them with `chroot`. Its `meson.build` has the `have_dlopen_dlsym` change from `patches/test-tree.diff`. |
| `native-counts.py` | Counts results: `python3 -I native-counts.py ../results/native/testlog.json` |

These run with `stream.ts` and `/tmp/gi`, for programs that `guest-tests.ts`
can't run or cases it can't separate:

| File | What it runs |
| --- | --- |
| `guest-build-tree.sh` | The fuzz programs, `max-version`, `gwakeup` and `1bit-emufutex`. |
| `guest-gio.sh` | `gschema-compile`, `gsettings`, `appinfo` and `desktop-app-info`. Needs `PKGS=busybox,python3`. |
| `guest-reruns.sh` | `gsettings`, `signals` and `mainloop` without the cases that stop them. |
| `guest-emufutex.sh` | `1bit-emufutex`, with more time. |
| `guest-option-argv0.sh` | `option-argv0`, linked with the library that the recipe builds, in `/b`. |
| `guest-count-cases.sh` | Skips one failing case after another, to count them. |
| `guest-gvariant-seeds.sh` | `gvariant` with the random seeds that need more or less memory. |

The first four also need a directory with parts of the build tree: `/gb` with
`gio`, `glib` and `gobject` from `/tmp/gw`, `/gs` with `gio` and `glib` from
GLib's sources, `/fz` with the fuzz programs and `fuzzing/README.md`, and `/mv`
with the `max-version` programs. I copied those by hand, and there is no script
for it, nor for linking `option-argv0`.

## patches: where the patches come from

`make-patches.sh` writes the GLib recipe's three patches, or writes them to the
directory you name. The result is identical to the patches on `packages/glib`.
Run `git checkout glib gobject gio meson.build` in the GLib tree afterwards if
you want it clean.

    bash patches/make-patches.sh /tmp/out

| File | What it is for |
| --- | --- |
| `gwasm.h`, `callsites.py` | The `G_CALL()` macro, and the edits that use it where GLib calls callbacks. |
| `signals.py` | Makes signals call their handlers through libffi. |
| `spawn.py` | Starts programs with `clone()`. |
| `mapped.py` | Reads a file into memory where there is no `mmap()`. |
| `apply.sh` | Applies all of these to the GLib tree and rebuilds it. |
| `irssi-patch.py` | Makes irssi's patch. Run it in a clean irssi 1.4.5 tree. |
| `test-tree.diff` | Changes for the test build only. It replaces the tests' own `fork()` calls, so that they compile, and turns off `dlopen()`. |
| `libffi-tree.diff` | Selects `static.c` in libffi's sources. |

## results: the raw output

| File | What it holds |
| --- | --- |
| `suite-final.txt` | The last full run: 315 installed programs in a guest with 6 CPUs. |
| `suite1.txt`, `suite2.txt` | The first full run, and a rerun of 35 programs. |
| `native/` | Native results: 394 programs, and the 9 in the "failing" group. Cut down to results and case lines. |
| `ffi-suite.txt` | libffi's tests: 91 of 106 call tests and 10 of 120 closure tests pass. |
| `logs/` | Each program's output from the last full run, and the output of the `guest-*.sh` scripts. |

350 programs ran both natively and in a guest: 325 pass in the guest and 340
natively. `suite-final.txt` has 310 of them, with 285 passes; its other five are
not in the native run. `option-argv0` passes with the recipe's library. The other
40 are in `logs/build-tree.log`, `gio.log`, `reruns.log` and `emufutex.log`: 32
fuzz programs, `max-version`, `gwakeup`, `gwakeup-fallback`, `1bit-emufutex`,
`gschema-compile`, `appinfo` and `desktop-app-info` pass, and `gsettings` fails.
`build-tree.log` also shows failures of the last four, from files missing in the
copied tree, and a timeout of `1bit-emufutex`. The other logs replace those.
