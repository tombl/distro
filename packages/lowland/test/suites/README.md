# The programs' own tests

Runs the test suites that the command-line programs in `lowland/pkgs` come with,
in a guest, and compares each result with the same release on native Linux with
musl. Only the differences count: a test that fails the same way on both isn't
about Lowland.

```sh
cd packages/lowland
node test/suites/run.ts --native                 # once, for something to compare with
node test/suites/run.ts sed grep                 # all without a name
node test/suites/run.ts bash --match 'redir|jobs'
```

It exits with 1 and prints the log when a result differs and `expected.tsv`
doesn't say so. After a fix, `--update` records the new results. Fill in the
cause of each new row. `--jobs N` is how many tests run at a time, and how many
CPUs a guest has.

- `programs.ts` has how to build each program and its tests' helpers, which parts
  its suite has, and how to run them and read the results.
- `suites.ts` builds a program in a guest, with its recipe's patches.
- `run.ts` runs the parts in a guest or a native sandbox, and compares the results.
- `native.nix` has the native tools. It needs Nix, and `bwrap` in the `PATH`.

Tests run as an ordinary user, so those for root are skipped on both sides.
A test may take 90 seconds natively, and 900 in a guest, unless `--limit` says
otherwise. In a guest a subshell takes 4 ms to start instead of 0.1 ms, and some
tests start more than 10,000.

A result of `flaky` in `expected.tsv` isn't checked, and `missing` is a test that
gave no result. These have no known result in a guest:

- three quarters of git's scripts. `--shard 1/4` is the part that has run
- BusyBox's `sha3sum`, which hasn't finished. It repeats five times what `md5sum`
  does in five minutes
- tar's 171 and 173, which need more memory than a guest has. `run.ts` leaves them out

## Causes

Most likely to matter to a script first.

| Cause | Meaning |
| --- | --- |
| redirection | A redirection that can't expand, such as `cat <<<${X?message}`, crashes the shell. #617 fixed it on main. This goes when the recipe has that patch. |
| fork | Our patches to coreutils left out a `fork()`. `mkdir -p` and `install -d` fail in a directory that can't be read, and `sort` ignores `--compress-program`. #695 fixed them on main. These go when the recipe has its patches. |
| speed | It starts thousands of processes, and can reach the time limit when others run beside it. |
| pages | It expects pages of 4 KiB. Ours are 64 KiB, and a file in a tmpfs takes whole pages. |
| ramfs | Without an MMU, the kernel's tmpfs is ramfs. It reports no size, so `df` leaves it out, and has no `SEEK_HOLE`. |
| stack | A program that runs out of stack is killed by a signal, and doesn't say "stack overflow": `sigaltstack()` is missing. |
| cast | A bug in gawk: `printf "%x"` of 2^64 or more relies on a conversion that C leaves undefined. Clang breaks it on x86-64 too. |
| tools | coreutils' `hostname` comes before BusyBox's in the `PATH`, and has no `-s`. |
| long | It is only for a `long` of 64 bits. |
| kernel | It needs a `/proc/cmdline` that claims to be empty, and newer kernels give its size. Some native ones do too. |
| agent | It expects one process called `init`. The guest agent has three. |
| groups | The tester has one group in a guest. `bwrap` adds one that can't be assigned. |
| native | It passes in a guest, and on some machines the native sandbox makes it fail or skip. |
