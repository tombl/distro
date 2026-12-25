# Unfinished Go programs

Working notes for picking this up. Delete this file before merging.

## State

- **glow 3.1.0**: never built in a guest. Compiled natively with the same
  compiler, it renders a page in a guest. Its reader (`glow DIRECTORY`) opens a
  file, then panics: glow uses its file watcher after failing to create it
  (`ui/pager.go`, `initWatcher`), and the kernel has no inotify. The test's
  `/an old oak/` can't match either, as the terminal gets styling around "old".
- **lazygit 0.68.0**: compiles natively. It has never run in a guest, and its
  test has never run. The screen texts the test waits for come from reading the
  source. It needs the `git` package.
- **restic, gh, Caddy, Hugo** (on `packages/go`): their tests pass in a guest
  with natively compiled programs. Building restic and gh in a guest ran out of
  memory under a 4 GB limit on the host process. Caddy and Hugo weren't tried.

## Memory for builds

Each pooled worker keeps up to 512 MiB of memory from programs that have
exited. The limit is `held_memory_limit` in the `node()` platform, in
`packages/lowland/src/machine/platform.ts`. I changed it only locally:

| Limit | Result under 4 GB |
| --- | --- |
| `{ memories: 256, bytes: 512 * 2 ** 20 }`, the default | shfmt and fzf built; yq ran out |
| `{ memories: 256, bytes: 128 * 2 ** 20 }` | age built; restic ran out |
| `{ memories: 1, bytes: 16 * 2 ** 20 }` | yq built, close to the limit; restic and gh ran out |

So a lower limit helps but isn't enough for restic and gh, which need more than
4 GB on the host or fewer compilers at once. `GOMAXPROCS` in `lib/go.ts` sets
that, now 2. Changing it rebuilds the standard library. With more memory, try
the default limit first.

yq also built once while the limit changed from 128 to 16 MiB. The passing test
used the later build, all at 16 MiB.

## The Go seed

`lib/go-seed.json` pins an image that isn't published yet. Make it with
`pnpm artifacts`, or `nix build .#go-seed`.
