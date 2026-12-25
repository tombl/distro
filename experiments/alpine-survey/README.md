# How much of Alpine builds for Lowland with no help

300 widely used C and C++ packages from Alpine 3.23, ranked by Debian popcon, each built with Alpine's own
APKBUILD against the SDK. On 2026-12-25, 245 had been tried: 72 build (29%), as do 29 of the 59 dependencies tried.
22 more build with one fix from `variants.sh` or `overrides/`. `results.tsv` has every package; `smoke.tsv` has what ran in a guest.

A build alone proves little: of 20 successes drawn at random, 19 did their job in a guest. mawk had quietly
lost its pipes, because configure found no fork(). cpio, libxpm, nano, ncurses and check also configured themselves without it.

    select.py                        ranking and dependencies, into ROOT/meta
    base.sh ROOT; variants.sh ROOT   the sandbox's /usr, and its copies with fixes and with stubs
    run.py ROOT [NAME...]            builds what has no result yet. TAG names the results, OVERRIDE a file of overrides/,
                                     LW_FIX the fixes: sdk flags symver shared gccname predef. WORKERS, JOBS, LIMIT, NOCACHE=1
    classify.py ROOT base > ROOT/classes-base.json; summary.py ROOT
    smoke.py ROOT TAG NAME...        runs jobs/NAME in a guest

## Not finished

- 55 of the 300 were not tried. `run.py ROOT` carries on with them.
- 33 failures from before the shared configure answers were corrected were not repeated: `TAG=recheck NOCACHE=1 run.py ROOT NAME...`
  with argon2 attr brotli cjson coreutils dash dmidecode findutils gdbm grep iputils keyutils klibc kmod libaio libbsd libcap libeconf
  libedit libev libffi libgcrypt libgpg-error libsepol linux-pam logrotate lz4 openssl perl sed sqlite tar utmps. (bzip2 and zstd failed the same way again.)
- `gccname` alone was tried on bzip2 only. Next: `TAG=fix-gcc LW_FIX="gccname shared flags"` with bzip2 iproute2 lm-sensors gsm lerc.
- c-ares wants `TAG=fix-both LW_FIX="sdk shared"`.
- The harness, not the port, stops gettext, libunistring, snappy, protobuf and nspr.
