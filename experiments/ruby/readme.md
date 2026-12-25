# Ruby 4.0.10 trial

Ruby runs in a guest if Binaryen's `--spill-pointers` pass runs over the linked
binary. This is a trial, not a package: it is cross-compiled outside the guest
and has no recipe. It replaces the notes on `wip/scripting-ruby`.

Ruby's collector scans the C stack for live objects, but a wasm local isn't on
that stack. The pass writes pointers there before each call. Without it, Ruby
frees objects in use and crashes. We need no compiler code of our own.

## Build it

The branch is based on `programs/scripting-languages` (38701d9), because the
scripts use its recipes and guest helpers. In a set-up checkout with the kernel
and guest agent in place:

```sh
export WORK=~/ruby-work
sh experiments/ruby/build.sh
node experiments/ruby/guest.ts 'ruby -e "puts RUBY_DESCRIPTION"'
```

`build.sh` downloads Ruby 4.0.10 and Binaryen 134, checks both, applies
`ruby-wasm.patch` (102 lines added, 35 removed, 15 files) and builds
`ruby.spill` with the pass and `ruby.opt` without it. It takes about 2 minutes
on 8 cores, if zlib and OpenSSL are already built. To take those from CI, unpack
the `packages` artifact of a CI run on the base branch and set
`LOWLAND_FINISHED` to the directory that holds its `refs`. openssl, psych, fiddle,
readline and continuation are left out of Ruby.

A cross-compiled Ruby doesn't load RubyGems at startup, by upstream's design.
Use `-rrubygems`. A build in the guest should not need that; it is untested.

## Test it

| Command, in this directory | What it does |
| --- | --- |
| `node guest.ts 'ruby /s.rb' /s.rb=stress.rb` | 29 checks that collect at every allocation |
| `node guest.ts 'ruby /s.rb' /s.rb=time-gc.rb` | The `time.c` crash below |
| `ZONEINFO=DIR sh core-tests.sh OUT` | Ruby's core tests; add `--gc-stress` to collect at every allocation |
| `NATIVE=1 sh core-tests.sh OUT2` | The same tests on native Ruby |
| `python3 compare.py OUT2 OUT` | What fails only in the guest |
| `CPUS=4 node guest.ts 'sh /s.sh' /s.sh=two-busy.sh` | The thread stall below |
| `sh bench.sh` | Speed with and without the pass |

Without `ZONEINFO`, about 50 time zone tests fail for want of the zone files.

## Results, 25 December 2026

- **Stress:** all 29 checks pass. Without the pass, the first one aborts.
- **Core tests under `--gc-stress`:** of 62 files, 35 finished and 27 hit a limit
  of 120 s. None crashed.
- **Core tests:** in 139 files, 30 tests fail only in the guest: 11 leap-second
  zones, 6 `Ruby::Box`, 5 crash reports, 4 `IO::Buffer.map`, and 4 that need
  `fork()`, openssl, RubyGems or another load error. This run had one CPU, and
  `test_optimization`, `test_regexp` and `test_thread` hung in it; see the stall.
- **Not run:** tests that make very many fibers, because each fiber is a thread
  and the host ran out of memory. `test_process` ran 138 of its 163 tests.
- **Size:** 7.8 MB without the pass, 13.7 MB with it (+75%), without names.
- **Speed:** ordinary work is 6 to 37% slower with the pass over two sessions, and exceptions about
  twice as slow, measured with the collector off.

### Two failures in `test_thread`

Both pass natively. Both remain with the kernel fix below, on 1 and 4 CPUs. The
cause of neither is known.

- `test_handle_interrupt_masks_sigint` fails. A thread sends SIGINT while the
  main thread masks it. "outer" should be printed once the mask ends, but isn't.
- `test_mutexes_locked_in_fiber_dont_have_aba_issue_with_new_fibers` times out
  after 10 s. It makes 2,000 fibers, and takes 0.13 s natively.

### `time.c` hid pointers from the collector

On 32-bit targets it keeps object pointers in 64-bit integers, which the pass
doesn't spill. `Time.local(2**40)` in a loop crashed. The patch makes it use
pointer-sized values on wasm. Other code could do the same; the stress runs
found none.

### Two busy threads stall without a kernel fix

A busy thread can take the CPU that Ruby's timer thread sleeps on, so threads
stop taking turns. `two-busy.sh` often stalls on this branch's kernel. With
[linux#169](https://github.com/tombl/linux/pull/169) and
[distro#697](https://github.com/tombl/distro/pull/697) it finished in 12 of 12
runs on 4 CPUs (7 to 10 s) and on 1 CPU (35 to 37 s). `test_optimization` then
passes, `test_regexp` lacks only a test helper that isn't built, and
`test_thread` has the two failures above. Ruby needs no change for this.

## Next

1. Write a Binaryen 134 recipe.
2. Write a Ruby recipe that builds in the guest, with openssl and psych, on
   [distro#691](https://github.com/tombl/distro/pull/691). Start both only when
   Lowland says that recipes can go on top of it. Add no Nix.
3. Keep Ruby's default time slice, and document `RUBY_THREAD_TIMESLICE` for
   1-CPU machines. There, a turn takes about 1 s even with the kernel fix. With
   `RUBY_THREAD_TIMESLICE=10`, `two-busy.sh` takes 7 to 8.5 s, not 36 s.
