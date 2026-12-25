A machine can now have about 500 disks. Before, it stopped at about 120 and the rest failed to probe with `-ENOSPC`.

Each virtio device takes one irq for config changes and one per queue, so 256 irqs ran out. This raises `NR_IRQS` to 1024, and a `static_assert` keeps it within what the pending-irq bitmap can hold.

**It lands after https://github.com/tombl/linux/pull/127**, which allocates irq descriptors on demand. Without #127, this costs every machine 192 KiB.

**Proof**: #127 (022b34153469) and this change (7810f3fbb6db) merge cleanly and boot together, both on `wasm` at 73007266fbf7. With 480 extra disks on 4 CPUs, the guest sees all 480 and its root disk. Unbinding a disk, binding it again and reading it worked 20 times out of 20.

The same test on earlier bases:

| Extra disks | CPUs | Kernel | Disks the guest sees, with its root disk |
| --- | --- | --- | --- |
| 200 | 1 | `wasm` at 396bee589df8 | 124 of 201 |
| 200 | 4 | the same with this change | 201, all of them |
| 480 | 1 | the same with this change | 481, all of them |
| 480 | 4 | the same with this change | 481, all of them |

**Cost**, for a guest without extra disks on 1 CPU, on `wasm` at 73007266fbf7:

| Kernel | `MemTotal` | Reserved at boot | `vmlinux.wasm` |
| --- | --- | --- | --- |
| `wasm` | 4187520 kB | 6848 kB | 5614456 bytes |
| `wasm` with this change | 4187328 kB | 7040 kB | 5812267 bytes |
| #127 | 4187584 kB | 6784 kB | 5551890 bytes |
| #127 with this change | 4187584 kB | 6784 kB | 5552021 bytes |

Compressed size of `vmlinux.wasm`, measured separately on `wasm` at 396bee589df8 with the same change at fffc33b9171a:

| Kernel | `gzip -9` | `brotli -11` |
| --- | --- | --- |
| `wasm` | 1909104 bytes | 1525605 bytes |
| `wasm` with this change | 1910386 bytes | 1525697 bytes |
| #127 | 1908292 bytes | 1525948 bytes |
| #127 with this change | 1908413 bytes | 1527198 bytes |

On an earlier base, on top of #127 at d3f9f0a83ed6, 138 of 139 library and guest tests passed in Node, and at 850550d5b731 all 16 browser tests passed in Chromium. The other one is a new test that isn't on main yet, for a guest with a busy CPU. It also fails now and then on plain `wasm` when the computer is loaded, so this change doesn't cause it.

This and https://github.com/tombl/linux/pull/168 replace https://github.com/tombl/linux/pull/92. I left out that PR's change to free irqs by hwirq, because I saw no failure from it.

It needs no host change.


