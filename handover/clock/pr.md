System calls in a guest get cheaper, most of all in Chrome. The kernel reads the host's clock on every system call, and looking up `performance` and its time origin each time cost more than reading the clock. They are now looked up once.

One `read()` or `write()` of a byte (`dd bs=1`), in ns. Median and range of 5 boots each, alternating between the two:

| | main | this |
|---|--:|--:|
| Node 26.12 | 646 [596–686] | 569 [543–646] |
| Chromium | 881 [854–911] | 447 [433–531] |
| Firefox | 621 [559–799] | 585 [555–591] |
| WebKit | 634 [588–652] | 576 [566–595] |

One read of the clock on its own, called from Wasm, in ns. Medians of two runs with 10 rounds each; Node had three:

| | main | this |
|---|--:|--:|
| Node 26.12 | 122–127 | 82–93 |
| Chromium | 416–417 | 103–105 |
| Firefox | 161–175 | 117–128 |
| WebKit | 222–224 | 203–207 |

**After the computer sleeps, the time is as right as before.** WebKit works out `performance.timeOrigin` from the wall clock on each read, and that is what keeps a guest right in Safari. So this still reads it each time there, and WebKit gains less.

To test it, I moved the browser's wall clock ahead by an hour, which to a page is the same as a sleep, and read the time in a program that was already running. Seconds the guest is behind the host, before → after the jump:

| | main | this | origin saved in WebKit too |
|---|--:|--:|--:|
| WebKit | 0 → 0 | 1 → 1 | 1 → 3601 |
| Chromium | 2 → 3602 | 1 → 3601 | 1 → 3601 |
| Firefox | 2 → 3602 | 1 → 3601 | 2 → 3602 |
| Node | 1 → 3601 | 1 → 3601 | not run |

That Chrome, Firefox and Node fall behind is an old bug, and https://github.com/tombl/distro/pull/564 is about it. The second or two before the jump is there on main too.

**Open risks**
- The sleep is simulated, on Playwright's Linux builds. I haven't closed a real laptop or tried Safari.
- WebKit is recognised by its user agent.
- Each read still makes a BigInt, about 30 ns of what is left. Removing it needs a kernel change, https://github.com/tombl/linux/pull/101.
