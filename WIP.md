# jj and uv: what's left

Delete this file before merging. Neither program has been built or run. On
paper, both dependency graphs resolve offline with the ports here: jj has about
390 crates and uv about 500.

## jj 0.48.0

- Build it: `lowland build ... ./src/pkgs/index.ts jj`. starship, with fewer
  crates, took 19 minutes at two jobs.
- Run `src/pkgs/jj/tests/jj.test.ts`. It has never run, even against a native
  jj, so a failure may be the test's. It needs Lowland's git built first.
- `sapling-streampager` (the built-in pager) is ported but never compiled here.
  `rpassword` and `rtoolbox` are in `WEB` only for jj.
- `no-mimalloc.patch` drops a dependency jj doesn't use on this platform.
- gix reads packs whole, hence `maxMemory` of 1 GiB. That figure is a guess.

## uv 0.14.0

The recipe can't build yet. It has no patch and no test.

- aws-lc-sys has no bindings for this target, and its C code uses `mmap()`.
  Try ring instead: the `rustls` and `reqwest` features and `aws-lc-rs` in
  `Cargo.toml`, `rcgen` and `aws-lc-rs` in `crates/uv-sigstore`, and wherever
  the default TLS provider is installed. Nobody has tried ring here.
- blake3's `mmap` feature: remove it in `crates/uv-extract/Cargo.toml`, and
  replace `update_mmap_rayon` in `src/dirhash.rs` there with ordinary reads.
  just's patch does the same.
- The names in `WEB` between this branch and `rust/programs`, other than jj's
  two, are for uv. They come from reading the sources, not from a build.
- Then write a test that does real work: make an environment, install a package
  from a local index, run it. Starting Python needs Lowland's python3.
