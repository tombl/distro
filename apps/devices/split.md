# How this branch divides into pull requests

This branch is the whole prototype. USB and serial are open as drafts. Bluetooth and
this page stay here, without a pull request. Whether USB goes into the kernel is still
open.

| | Contents | Size | Where | Needs |
| --- | --- | --- | --- | --- |
| 1 | USB over a socket and USB modems in the kernel | +6/−1 | tombl/linux#166 | |
| 2 | usbutils and dfu-util, with libusb and libudev-zero | +154 | #680 | #691 |
| 3 | `attachUsb()`, its tests and the kernel pin | +896/−5 | #687 | 1, 2 |
| 4 | Serial ports as USB modems, with tests | +477/−4 | #688 | 3 |
| 5 | Bluetooth LE in the kernel | +7/−5 | tombl/linux `devices/bluetooth-defconfig` | |
| 6 | Bluetooth LE on the host, bluez-tools, tests and the kernel pin | about +1240 | this branch | 5 |
| 7 | This page | about +440 | this branch | 4, 6 |

## What has to change first

- **Kernel options move to `distro/by-name/linux/package.nix`.** Optional features are
  no longer chosen in the kernel's `defconfig`. That leaves nothing of 1, whose options
  move into 3. Of 5, only the fix to how exports are disabled stays in the kernel,
  because Bluetooth doesn't link without it.
- **The packages become recipes with Node tests** on #691, in the format of #549. That
  covers 2, bluez-tools, this page, and the libusb test program and disk image that the
  tests of 3 use.
- **`attachUsb()` moves to the `Guest`** that `agent.init()` returns since #700. This
  page needs the new boot steps too.
- **A host half goes in the same pull request as the kernel pin** that needs it.

## Kernel size

Before and after on the kernel that main pinned at the time:

| | Bytes | With gzip |
| --- | --- | --- |
| Base | 6,278,661 | 2,130,458 |
| With USB and serial | 6,432,950 | 2,192,304 |
| With Bluetooth too | 6,941,221 | 2,367,241 |

USB's difference is net: 1 also removes HID, which the kernel otherwise builds in.
Bluetooth's difference includes the kernel's crypto API, which it selects.
