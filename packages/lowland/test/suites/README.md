# Run the programs’ own tests

From `packages/lowland`, after the [normal setup](../../../../contributing.md#building-and-running),
run the same selection as CI or pick a program by name.

```sh
node --test test/suites/suites.test.ts
node --test --test-name-pattern='^git$' test/suites/suites.test.ts
```

CI builds the programs with their upstream test helpers alongside the other
packages. Each package test job runs three programs. It remembers a pass for
each guest filesystem, kernel, agent and Node runner. Changing an unrelated
recipe leaves those inputs alone. A missing cache entry runs the tests again.

The selection in [suites.test.ts](suites.test.ts) includes regressions for
Bash redirections, coreutils in unreadable directories, sort with compression,
and xargs reading from a seekable file. It checks the guest against recorded
results. Even one BusyBox script, `sha3sum`, took 456 seconds in a guest in
the original survey, so CI runs a selection from each suite.

## Compare with native Linux

On x86-64 Linux with unprivileged user namespaces, Bubblewrap, GNU tar, cp and
patch, set `FULL=1`. The native tests need an executable tmpfs at
`/dev/shm` or `$SUITES_TMPDIR`. This builds the same release twice and compares each test.
The native build uses the compiler and tools in [alpine.json](alpine.json)
and the project's release fixes. Only the guest gets the port's patches.

```sh
FULL=1 node --test --test-name-pattern='^sed$' test/suites/suites.test.ts
FULL=1 MATCH='^t0001-' node --test --test-name-pattern='^git$' test/suites/suites.test.ts
FULL=1 SHARD=1/4 node --test --test-name-pattern='^git$' test/suites/suites.test.ts
```

`MATCH` selects scripts or make targets. `SHARD=I/N` takes every Nth one,
starting at I. `JOBS` sets the number of workers and guest CPUs (default 2).
`LIMIT` overrides the time limit in seconds for individual commands (90
natively, 900 in a guest). The build cache is under `$XDG_CACHE_HOME/lowland`
or `~/.cache/lowland`.

Both sides run as an ordinary user. The upstream drivers decide which tests
need root or optional features. The runner leaves out tar tests 171 and 173
because reading holes in an 8 GiB file exhausts guest memory. It omits
gnulib's own tests, the find tests that need DejaGnu, gawk's optional
extensions and Git's HTTP tests. Git runs without curl, Perl, Python or Tcl.
Two checks require fork() and are excluded on both sides. The findutils
helper `tests/xargs/test-sigusr` forks a child, and Git’s t7900.72 waits
for `git maintenance` to detach.

## Read the results

[expected.txt](expected.txt) groups exceptions by cause, as in the conformance
tests. Each line gives the expected guest result and test name. Unlisted
tests must pass in CI and match native Linux in a full comparison.
`missing` means the other side reported a test that the guest didn't.
`flaky` records a result that varies. Check a new difference on both sides
before adding it here.

| Cause | Explanation |
| --- | --- |
| pages | The guest allocates whole 64 KiB pages for files. |
| ramfs | Without an MMU, tmpfs uses ramfs. It reports no size and lacks SEEK_HOLE. |
| long | The test requires a 64-bit long or size_t. |
| cast | gawk converts a number at least 2^64 to an integer. Clang also gives the wrong result on x86-64. |
| stack | grep cannot use sigaltstack to diagnose stack overflow. |
| tools | GNU hostname shadows BusyBox’s and lacks -s. |
| agent | The test expects one process named init. |
| groups | The native sandbox and guest expose different supplementary groups. |
| kernel | Some kernels report a size for /proc/cmdline. |
| native | The native platform skips or fails the test, including Windows-only Git checks. |
| speed | The script starts thousands of processes and can hit the time limit. |
