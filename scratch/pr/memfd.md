Programs can create in-memory files with `memfd_create()`, pass them to other programs, and seal them so that their size or contents can't change. Wayland clients and compositors share window pictures this way. In a guest, programs use them with `read()` and `write()`, because there is no `mmap()`.

Today the system call is switched off. Switching it on isn't enough: every call fails with "File too large".

- **Creating one failed** because it asks ramfs for an empty file, and the code that reserves memory for a new size can't handle zero. An empty file now needs no memory.
- **Seals had nowhere to live.** They are kept in tmpfs's own inode, and without an MMU a memfd is a ramfs file. They now live in a field that ramfs leaves unused, and are enforced on write, truncate and `fallocate()`.
- **`memfd_pin_folios()` accepts any file that can have seals.** With an MMU those are the same files as before. udmabuf needs this, in a later PR.

## Proof

I ran the same C test in a guest on `wasm` with only the config option on, and on this branch. The host code was that of https://github.com/tombl/distro/pull/613, which this kernel needs.

| | `wasm`, option on | This branch |
|---|---|---|
| `memfd_create()` | fails, "File too large" | works |
| Resize, read and write, read past the end | can't be reached | works |
| Shrink, grow and write seals | can't be reached | enforced, "Operation not permitted" |
| Adding a seal after the seal that forbids it, or without `MFD_ALLOW_SEALING` | can't be reached | refused |
| Sealing an ordinary file | not run | refused, as on Linux |
| Another process writes to it and reads from it | can't be reached | works |

With this kernel on the same host code, tombl/distro's 125 guest integration tests, its LTP filesystem test, its kcmp kselftest and its 16 Chromium tests pass.

The kernel grows from 6,288,811 to 6,292,533 bytes.

## Risks

- **musl still hides the declaration**, so a C program has to declare `memfd_create()` itself. Whether to change that is a separate decision.
- **https://github.com/tombl/linux/pull/154 needs one more check once both are in.** It adds hole punching, which must fail with `EPERM` on a memfd sealed with `F_SEAL_WRITE` or `F_SEAL_FUTURE_WRITE`. Git merges the two without a conflict and without that check, so sealed contents could be erased. Whichever lands second adds it.
- **Its memory isn't limited**, like everything in ramfs. https://github.com/tombl/linux/pull/113 adds limits for tmpfs mounts. It is based on Linux 7.4 and conflicts with `wasm` in `fs/ramfs` already, in the same places with and without this change.

There is no change to the host. A guest test comes as its own tombl/distro PR once this is merged and https://github.com/tombl/distro/pull/613 has landed.
