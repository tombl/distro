Lets device drivers work on the guest's own memory, and lets anyone write one with `virtioDevice()`. This is the first half of "machine as plain values" from https://github.com/tombl/distro/pull/549. The second half deletes plugins.

```js
const entropy = virtioDevice(() => ({
  id: 4,
  queues: 1,
  kick(_index, queue, signal) { /* read and fill the guest's buffers */ },
}));
```

`virtioDevice()` replaces the internal `VirtioDevice` class and its copying mode. The console, network, vsock and entropy devices now read and write guest memory in place, as disks and virtio-fs already did.

**What changes for callers**

- A device is a plain record, `{ virtio, … }`, and `device.closed` is now `device.virtio.closed`.
- `bootMachine()` still takes `plugins`, and accepts these devices among them.
- A guest reset waits until drivers have finished with the guest's memory. Each kick gets a signal that aborts when the guest takes the queue back. A console reader that never takes the output, or a network port that never takes a frame, therefore doesn't hold up the reset.
- Closing the vsock device no longer sends a reset packet to the guest for each open connection. The host's side of each connection still ends.

The kernel pin stays the same, and no host import is added or removed.

**Throughput.** I ran main (a4bf1c9) and this PR merged into it in turn, for 10 rounds of 24 MiB per path, in an Amp orb with 4 CPUs and 8 GB. These are medians in MB/s, with the range in brackets:

| Path | main | this PR |
|---|---|---|
| Guest to host, TCP | 8.9 (6.9–10.2) | 9.2 (8.4–10.0) |
| Host to guest, TCP | 11.7 (9.5–15.3) | 13.0 (11.7–15.3) |
| Guest to guest, TCP | 11.9 (9.5–14.2) | 13.4 (10.8–14.4) |
| Guest to host, vsock | 57.3 (42.4–61.1) | 62.9 (48.8–73.0) |

The ranges overlap, so read this as "not slower".

**Left out**

- Plugins, `machine.closed` and boot options stay as they are until the second half.
- `blockDevice()` and `FSError` stay as on main. Runtime PR 4 (storage) brings #549's storage functions, disk serials and `SystemError`.
- #549's DHCP and network offload are not here either.

**Tests.** I ran these on the PR merged into main at a4bf1c9, in the same orb:

- The library and guest tests pass (139), and so do Chromium, Firefox and WebKit (16 each), the service worker, the live site, the bridge site and the runner.
- 143 other checks pass, mostly VM tests. CI has to cover the Rust ones, `treefmt` and the VM test-outcome check, because the orb would have had to compile rustc or Node.js for them.
- A new test covers a stalled console reader and a stalled network port during a reset. The network test now also unbinds and rebinds the NIC in Linux while a frame is stuck. Both fail when the wait ignores the abort signal.
- A new guest test reuses a disk after its machine was killed, once `device.virtio.closed` has settled.

**Overlap.** https://github.com/tombl/distro/pull/705 adds an argument to `virtio.reset`, and conflicts with this PR only in `virtio/device.test.ts`. Whichever lands second updates the tests' `reset()` calls.
