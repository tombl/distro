A machine with many disks boots and powers off faster: with 100 extra disks, boot takes 1.5 s instead of 3.4 s, and power-off 0.16 s instead of 2.2 s.

Linux resets every virtio device when it registers it and again at power-off. The kernel polled for the end of each reset once a tick, so every device cost 10 to 20 ms. The host now raises an irq when a reset is done, and the kernel sleeps until then. All devices share that irq.

**The host must change with it.** `virtio.reset` takes the irq as a third argument. With an older host the kernel sleeps for ever at its first device. The host half is ready on the branch [`virtio/reset-irq`](https://github.com/tombl/distro/tree/virtio/reset-irq) in tombl/distro. It becomes a PR there, together with the kernel pin, once https://github.com/tombl/distro/pull/613 has merged.

**Proof**, on `wasm` at be70ec941bbf, Node, 1 CPU, three runs each:

| | Before | After |
| --- | --- | --- |
| Boot, 100 extra disks | 3316, 3373, 3363 ms | 1459, 1498, 1477 ms |
| Power-off, 100 extra disks | 2187, 2209, 2199 ms | 146, 162, 166 ms |
| Boot, no extra disks | 1308–1403 ms | 1307–1383 ms |
| Power-off, no extra disks | 186–206 ms | 140–161 ms |

The `lowland` suite passes with both halves on the host code of #613 in tombl/distro: 125 of 125 tests, in Node.

**Open risks**
- Not run in a browser yet.
- The irq goes to the CPU that waits for the reset. If a program that never enters the kernel takes that CPU meanwhile, the reset finishes late. https://github.com/tombl/linux/pull/91 adds a way to send an irq to an idle CPU. Once both are in, this irq should use it.

This and https://github.com/tombl/linux/pull/167 replace https://github.com/tombl/linux/pull/92.

**Lands after:** nothing in this repository, but only together with its host half.
