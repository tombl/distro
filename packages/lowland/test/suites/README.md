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

- `build.sh` compiles a program and its tests' helpers, with its recipe's
  patches and options in a guest, and unpatched natively.
- `run.sh` runs parts of a suite and prints one line for each test.
- `native.nix` has the native tools. It needs Nix, and `bwrap` in the `PATH`.
- `xargs.sh` runs the xargs tests, which are written for DejaGnu.

Tests run as an ordinary user, so those for root are skipped on both sides.
A test may take 90 seconds natively, and 120 in a guest,
unless `--limit` gives more. In a guest a subshell takes 4 ms to start instead of
0.1 ms, so tests that start thousands need `--limit 600`.

A result of `flaky` in `expected.tsv` isn't checked. `missing` is a
test that gave no result, such as one after its script was killed. sed, bash, grep,
findutils and BusyBox have run in a guest. The others have only run natively, so
their differences are not listed yet.

## Causes

Most likely to matter to a script first.

| Cause | Meaning |
| --- | --- |
| redirection | A redirection that can't expand, such as `cat <<<${X?message}`, crashes the shell. #617 fixed it on main. This goes when the recipe has that patch. |
| speed | It starts hundreds or thousands of processes, and is killed at the time limit. |
| stack | A program that runs out of stack is killed by a signal, and doesn't say "stack overflow": `sigaltstack()` is missing. |
| pages | It expects pages of 4 KiB. Ours are 64 KiB, and a file in a tmpfs takes whole pages. |
| tools | coreutils' `hostname` comes before BusyBox's in the `PATH`, and has no `-s`. |
| long | It is only for a `long` of 64 bits. |
| agent | It expects one process called `init`. The guest agent has three. |
