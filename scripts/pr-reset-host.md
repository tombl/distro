**The kernel pin here is temporary.** It points at the head of https://github.com/tombl/linux/pull/168. Once that PR is merged, it moves to the commit on `wasm`. The two merge back to back.

Machines with many disks boot and power off faster: with 100 extra disks, boot takes 1.7 s instead of 3.6 s, and powering off takes 0.18 s instead of 2.2 s.

The guest used to poll once a tick for the end of every device's reset. The kernel now passes an irq with `virtio.reset`, and the host raises it when the device has finished with guest memory.

**Host imports:** none is added or removed. `virtio.reset(id, done)` becomes `virtio.reset(id, done, irq)`. The kernel and the host change in one PR because neither works without the other: on an older host, the new kernel waits for ever at its first device.

**Proof**, Node, 1 CPU, five runs each, alternating. "Before" is tombl/linux `wasm` at cd37ba949d8f with main's host code; "after" adds both halves:

| | Before | After |
| --- | --- | --- |
| Boot, 100 extra disks | 3476–3862 ms, median 3649 | 1585–1801 ms, median 1741 |
| Power-off, 100 extra disks | 2199–2250 ms, median 2232 | 171–184 ms, median 175 |
| Boot, no extra disks | 1491–1670 ms, median 1499 | 1326–1662 ms, median 1508 |
| Power-off, no extra disks | 196–243 ms, median 217 | 151–190 ms, median 180 |

With exactly this kernel, on main before #700, these checks passed in an orb: `lowland` (138 of 138 tests), Chromium, Firefox and WebKit (16 of 16 each), the service worker and the site. On top of #700 only this PR's CI has run them.

**What else the pin brings:** three kernel PRs merged after #698: https://github.com/tombl/linux/pull/119 (smaller kernel), https://github.com/tombl/linux/pull/160 (tmpfs keeps its size limit) and https://github.com/tombl/linux/pull/118 (comments).

This PR adds no Nix check.

**Open risk:** existing tests boot and reset devices, but no test checks the speed.
