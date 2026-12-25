# Ripgrep 15.2.0 on Lowland

**The original upstream searcher ran on the MMU kernel and used file mappings.** The stock build needed the existing distro patch that disables them. Both guests produced the exact count of 32,768 on each 64 MiB fixed-string and regular-expression search. The MMU trace confirms two mapped searches and two buffered searches. Stock ran both buffered commands and rejected an explicit request for mmap. These are functional tests in real Linux boots under Node with one vCPU. No timing conclusions follow from these checks.

## Inputs and build

The distro pin is BurntSushi/ripgrep at 435f59fc4b43af3ab32f34d53fa34978f393fe52. The source came from the GitHub archive for that revision. The unmodified directory's NAR digest matches the distro pin, sha256-tEE7D6kKw6/CdzfFgm1l/YS4f2lYZCN0IQLNEI+z5q4=. The vendor script used the local Cargo cache and fetched missing archives from crates.io. It verified the package checksums in that revision's Cargo.lock. Cargo then ran offline with the distro's patched libc 0.2.186 crate. No Rust compiler or standard library rebuild was needed. The local compiler is rustc 1.99.0-nightly 0e29c21d9 with LLVM 22.1.8 and the wasm32-unknown-linux-musl target built in. The release profile disables LTO and uses one codegen unit. The linker strips both images.

The MMU linker uses the SDK path read from ../../sdk-env. The stock linker uses the original rust-cli-matrix sysroot under /nix/store/cpnr6l7m2farx9595w9n3zwyknrprgrc-sysroot. Both SDKs specify a 256 MiB logical maximum. Only stock applies ../../distro/distro/by-name/rust-cli-matrix/ripgrep-no-mmap-wasm.patch. The MMU application and memmap2 use their upstream source, without a no-mmap guard.

| Executable | Bytes | SHA-256 |
|---|---:|---|
| rg-stock.wasm | 3061056 | 609bdf65533b876190b3295bcd3e82a9a7c933b0ea5a919384dc42ab69b4b0f9 |
| rg-mmu.wasm | 3102858 | cd352eba3fe7979f0af2f761b19d9e9f7c28ef77a9585b0b54c7ecdd51ddd211 |

Run from /home/me/lowland-mmu/compiler/rg. The extracted upstream sources, verified vendor directory, toolchain wrappers and both executables are already present.

    taskset -c 16-23 python3 check-source.py
    taskset -c 16-23 python3 vendor.py
    taskset -c 16-23 ./build mmu
    taskset -c 16-23 ./build stock
    taskset -c 16-23 ./timers
    taskset -c 16-23 node smoke.mjs stock
    taskset -c 16-23 node smoke.mjs mmu
    taskset -c 16-23 ./check

The smoke checks the version, text and line number, a 4 MiB search with 2,048 matches, a regular expression straddling a 64 KiB boundary on MMU, and the stock diagnostic. The larger check uses the exact benchmark fixture. It passes --trace to rg and replaces the timer clock with a counter. Ignore all synthetic clock values in check-*.log. The useful evidence is the per-search trace and successful output validation. The logs are stock-smoke.log, mmu-smoke.log, check-stock.log and check-mmu.log.

## Performance harness

The scripts adapt the existing distro benchmark. The --grep option supplies the rg image. The guest clock measures posix_spawn through waitpid for a single-threaded search, with setup and output validation outside the interval. The executable has no live rg ancestor, so worker startup and exec costs count. Warm code-cache hits depend on the host being tested. The fixture writes exactly 64 MiB of resident log data before measuring. Use the real timer images below, with the desired CPU affinity and boot/sample counts.

    node bench.mjs ../../stock/dist/index.js ../../busybox timer-stock.wasm --grep rg-stock.wasm fixed-read regex-read --boots 3 --warmup 3 --samples 10
    node bench.mjs ../../models/v3/dist/index.js ../../mmu-busybox/bin/busybox timer-mmu.wasm --grep rg-mmu.wasm fixed-read fixed-mmap regex-read regex-mmap --boots 3 --warmup 3 --samples 10

Compare the two MMU modes on the same executable to isolate the search strategy. Comparing stock and MMU also changes libc, application capabilities, host and kernel. Do not infer browser latency from these Node checks.
