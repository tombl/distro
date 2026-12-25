# Tools for testing Zig in guests

Scripts behind the results in https://github.com/tombl/distro/pull/669 and https://github.com/tombl/distro/pull/683, and what is left to do on #669. This branch shares no history with `main` and is not meant to be merged.

## Running them

Everything needs Nix, and `REPO` set to a checkout of tombl/distro. Run one VM or browser at a time: the tests depend on timing.

    git worktree add ../zig-guest-tools origin/backup/zig-guest-tools
    export REPO=$PWD             # with zig/chromium-stack checked out
    cd ../zig-guest-tools
    browser/setup.sh             # once, and again when REPO's branch changes

| Command | What it does |
|---|---|
| `browser/control.sh` | Boots a disk whose test exits 3. Every engine must report `fail` |
| `browser/checks.sh zig-check-sqlite` | Boots a VM check's disk in Chromium, Firefox and WebKit. `REF`, `ENGINES` and `CPUS` are optional; `zig-toolchain-check-units` needs `CPUS=4` |
| `node-checks.sh zig/with-c` | Runs every Zig check of a branch under Node |
| `guest.sh ENGINE SCRIPT ZIG.tar [SOURCES.tar]` | Runs a script in a guest. The engine is `node` or a browser |
| `host/setup.sh zig/with-c-bitcode` | Builds that branch's compiler for this machine, in about a minute. It needs a local branch |
| `host/zigw build-obj lib.zig -lc` | Runs that compiler, targeting guests. Edit `host/work/src`, then run `host/build.sh`. `build-exe` fails on `zig/with-c-bitcode` until step 6 below is done |
| `host/locals.py`, `host/maxmem.py` | Show a WebAssembly file's locals per function (engines allow 50,000), and its memory limits |

`ZIG.tar` is a built package: `tar cf zig.tar -C "$(nix build --no-link --print-out-paths "git+file://$REPO?ref=refs/heads/zig/chromium-stack#zig")" usr`. Scripts for `guest.sh`:

- `guest/translate-c.sh` compiles `translate-c`, whose C parser overflowed Chromium's stack with the C backend. Use it to check a compiler in browsers without C support.
- `guest/trial.sh` tries `zig init`, a system library, `-femit-docs` and ziglua's 99 tests. `guest/sources.sh sources.tar` fetches what it needs.

**The browser scripts work only on branches from before https://github.com/tombl/distro/pull/691**, such as `zig/chromium-stack`, because they use that host API and Nix's test disks. On `main`, `bootMachine()` takes `plugins` and `initcpio` in place of `devices`, `bootConsole` and `initramfs`, `machine.closed` replaces `machine.exited`, and the runner is JavaScript. Read https://github.com/tombl/distro/pull/700 too before porting `browser/page.js`.

## Next steps for #669

Wait until #691 is in and Lowland gives the word. Then redo #669 as a recipe, with Node tests and no new Nix checks or shell tests. #669 needs the compiler from https://github.com/tombl/distro/pull/647. Don't push to #669 or #683 before that; bitcode makes #683 unnecessary.

1. **Start from `zig/with-c-bitcode`.** It has only the compiler patch. `zig/with-c` has the rest: the tests, the three projects and the changes they need.
2. **Ship what Zig would otherwise build on first use:** `translate-c`, `docs.wasm` and `libubsan_rt.a`, next to `maker` and `libcompiler_rt.a`. `package.nix` in `zig/with-c` has the commands, and the links to Clang's and libc++'s headers. `docs.wasm` must be prebuilt, because Zig without LLVM can't link it.
3. **Add `reference_types` and `multivalue`** to the CPU features in `lib/std/zig/system.zig`. A guest detects `lime1`, which turns reference types off, and Clang 23 then crashes on C that calls `setjmp()`.
4. **Join all objects in `zig build-obj`.** With Zig and C sources it keeps only the C object and reports success. `zig/with-c` uses `wasm-ld -r`.
5. **Use the system's linker when there is no Zig source.** Zig then picks its own WebAssembly linker, which panics on a C object that uses `setjmp()` ("invalid enum value"). The cause is `break :b use_llvm` for `use_lld` in `src/Compilation/Config.zig`: `use_llvm` is false without Zig source.
6. **Don't build Zig's own libc.** `zig build-exe x.zig -lc -target wasm32-linux-musl` fails in a guest with "'vtable' is not marked 'pub'", though it works without `-target`. `wantsZigC` in `src/target.zig` should be false here. #647 has this bug too.
7. **Keep the memory limits:** 4 GB with a 64 MB stack for `zig`, and 2 GB with a 16 MB stack for `maker` and `translate-c`. The linker takes the last of each flag, so check the result with `host/maxmem.py`. A `zig` capped at 256 MB failed with `OutOfMemory`.
8. **Build SQLite in Chromium.** It hasn't been tried with bitcode, and it is what overflowed the stack before. Use `-Doptimize=safe`: in Debug mode one function has more locals than engines allow.

Steps 3 to 5 were reproduced with the native compiler from `host/setup.sh zig/with-c-bitcode`, and step 6 in a guest with `zig/guest-bitcode` (`5bcb56d9`). Example for step 4. The last command should find `twice`, and prints 0; without `add.c` it finds it:

    printf 'int add(int a, int b) { return a + b; }\n' >add.c
    printf 'extern fn add(a: c_int, b: c_int) c_int;\nexport fn twice(a: c_int) c_int { return add(a, a); }\n' >lib.zig
    host/zigw build-obj lib.zig add.c -lc -femit-bin=both.o && strings both.o | grep -c twice

`zig-toolchain-check-units`, from https://github.com/tombl/distro/pull/645, hung in 2 of 5 runs on Linux 7.1.5 and in none of 4 on 7.4, in "tasks spawned in group after Group.cancel are canceled". The cause is unknown.
