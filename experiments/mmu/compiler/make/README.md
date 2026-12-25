# GNU make for the compiler workload

The guest executable is `make.wasm`, GNU Make 4.4.1, 245167 bytes. Place
it at `/bin/make` or another directory on PATH. Recipes may require
`/bin/sh`, file utilities and a writable temporary directory.

## Rebuild and check

Run from `/home/me/lowland-mmu/compiler/make`.

```sh
taskset -c 16-23 ./build >build.log 2>&1
taskset -c 16-23 node boot.mjs 1 >boot-1.log 2>&1
taskset -c 16-23 node boot.mjs 2 >boot-2.log 2>&1
```

The build script copies unmodified GNU make sources from
`/nix/store/iypma8pqbg04b78xfm9301yal2w7yzjc-source`, preserving timestamps
to avoid triggering aclocal, then loads the same SDK environment as
`../../mmucc`. The cross compiler is
`/nix/store/q4jdq37xqhcbxid4mcigdk5n2gbnkx73-wasm-sdk/bin/wasm32-unknown-linux-musl-cc`.
The script configures in `src`, builds at -O2 with at most two jobs and
checks `USE_POSIX_SPAWN=1`. See `configure.log`, `src/config.log` and
`make.log`. A repeated invocation is incremental. The initial copy without
preserving timestamps required regenerating the autotools files and failed.
The current build preserves timestamps. Upstream C sources produced
non-prototype and string comparison warnings.

The local fixture boots the v3 MMU Linux package, the distro's MMU BusyBox
and the original `distro/by-name/make/functionality-test.sh`. Both one and two
vCPUs passed dependency builds, incremental checks, -j2 jobs, shell function
expansion and failed-recipe handling. The output marker is `MMU MAKE PASS`.
This test exercises GNU make itself. The zlib compile is a separate workload.

| File | SHA-256 |
|---|---|
| make.wasm | ca16b5ac7c465ca2a96b0d8a06aa872869cebb900377c52d7d26b99d8c7850f2 |
| models/v3/vmlinux.wasm | 199ac508ed5a8b1e3cb77f23a88142d670a0aeda1458ec28215a0d36dcffbc7f |
| functionality-test.sh | a3dcbff2bc584284af706714f883a9aaeb9a3e5ad1f5b619c8799067034be188 |
