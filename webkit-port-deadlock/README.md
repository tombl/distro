# WebKit's message port deadlock

Scratch tests, not for merging. They show two things about Playwright's WebKit 27.2 (`webkit-2370`):

- Transferring message ports between workers that end can freeze the page for good. WebKit fixed this in
  032ca0915515 (https://bugs.webkit.org/show_bug.cgi?id=334558).
- Sending each new worker's init message through the page instead (`first-choice.patch`) avoids the ports, but the
  page then keeps programs' modules and memories, and guests run out of memory.

## Running them

In the root of the checkout, after `nix develop -c pnpm install`, `webkit-port-deadlock/setup.sh` builds main and the patch into `/tmp/ab`. `env.sh` holds
store paths of one build; replace any that you don't have. `inspect.sh` needs gdb (or `$GDB`) and sudo, and **ends every
WebKit process on the machine** when it is done.

    cd webkit-port-deadlock
    ./inspect.sh /tmp/log ./env.sh ports2.mjs 60 4 100 0 end 1          # deadlocks
    STAY=1 ./inspect.sh /tmp/log ./env.sh ports2.mjs 60 4 100 0 end 1   # control: the ports are never transferred
    ./env.sh memory.mjs <main|fix|execpage|userpage|nonepage|fixgc> <rounds> <vfork|fork|big>
    ./env.sh reopen.mjs <main|fix> <guests>

`fix` is the patch. `variants.py` makes the last four builds, which only serve to find the cause.

## The deadlock

A plain page without a guest: 4 pairs of workers pass 100 ports through the page, close them, and end at the same moment.

| `ports2.mjs`, up to 60 s | froze |
|---|---|
| both workers end (`0 end 1`: 5 runs, `3 end 1`: 1 run) | 6 of 6, each within about 3 s |
| the same, but the ports are never transferred | 0 of 3 (19,033 to 24,256 batches) |
| both workers collect garbage instead (`60 4 100 3 gc 1`, `60 2 500 6 gc 0.2`) | 0 of 2 (967 and 911 batches) |

It reports a hang about 36 s after it happens. Four of the frozen pages were inspected. In each, one worker held
WebKit's port lock and was asking for it again, and the main thread was among those waiting. The offsets in `inspect.py`
fit only `webkit-2370`. `ports.mjs`, an earlier attempt that only collects garbage, never froze (3 runs of 60 s).

This tests WebKit, not Lowland: a fix in Lowland needs its own stress run with guests.

## Memory

The page process's resident memory without file pages, with 4 CPUs:

| | main | first choice |
|---|---|---|
| `vfork`: 200 × `ls` from one shell | 453 MB | 1,462 MB |
| the same, after closing the guest | 238 MB | 1,264 MB |
| `fork`: 400 shells that each fork, 2 runs | all ran; 502 and 516 MB | "Out of memory" between 100 and 200 shells, both runs |
| `big`: 120 shells that hold 16 MB and fork, 2 runs | 557 MB, both runs | 6.5 and 7.0 GB; the first ended "out of memory" |
| `reopen.mjs`: 5 guests, 60 forking shells each, 2 runs | 420 and 421 MB | 766 and 775 MB, no failures |

What goes through the page decides what it keeps (one run each, after 200 programs):

| build | through the page | `vfork` | `fork` |
|---|---|---|---|
| `main` | nothing | 450 MB | 477 MB |
| `nonepage` | kernel threads' messages | 455 MB | 483 MB |
| `execpage` | exec'd modules | 1,434 MB | 1,452 MB |
| `userpage` | memories of programs that fork or start threads | 473 MB | 1,175 MB, out of memory |
| `fixgc` | everything, and the page is made to collect after each spawn | 458 MB | 565 MB |

`relay.mjs` sends 60 memories or modules through a page without a guest. There the page did not keep them, so it takes a
guest to see this. What `fixgc` costs the page was not measured.
