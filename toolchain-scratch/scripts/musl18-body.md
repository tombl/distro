**Don't merge this.** https://github.com/tombl/musl/pull/21 replaces it, and this PR closes once that one is in `master`.

`realloc` moves a large buffer every time it grows, because our mallocng leaves out the `mremap` path on wasm. Growing a buffer to 32 MB in steps of 8 KB copies all of it at each step and takes 8.5 s.

The commit on this branch, 483d63b7, fixed that by adding an `mremap` to our changed copy of mallocng. [6be32897](https://github.com/tombl/musl/commit/6be32897) in https://github.com/tombl/musl/pull/21 fixes it another way: mallocng's own files are upstream's again, and only mallocng sees the `mmap`, `munmap` and `mremap` that they call. Growing the same buffer takes about 7 ms there.

The speed tables, tests and open risks are in https://github.com/tombl/musl/pull/21.
