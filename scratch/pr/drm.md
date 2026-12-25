**A draft until Tom has seen a demo and decided on the size.** It changes nothing in today's kernel: the option stays off, and the kernel is as large as before.

It lets the kernel's own virtio-gpu driver work without an MMU. A kernel built with it gives a guest that has a virtio GPU a display: `/dev/dri/card0` for programs that set modes and flip pages, such as Wayland compositors, and `/dev/fb0` for programs that write pixels.

The driver asks for an MMU, but only `mmap()` of its buffers needs one.

- **`vmap()` crashed the kernel** without an MMU. It now returns the address of pages that are already next to each other, and fails for others. The driver's own buffers are allocated in one piece.
- **virtio-gpu and the buffer helper it uses no longer ask for an MMU.** The helper's page fault handler still has to compile and link, although nothing can call it: that takes an `#ifdef` and a stub.

To turn it on, a build enables `VIRTIO_MENU`, `DRM`, `DRM_VIRTIO_GPU` and `FB`, and disables `FRAMEBUFFER_CONSOLE`, whose text would draw over what programs show. No defconfig change is needed.

## Proof

On `wasm` at `1924d3a0aac8`, with those options, in a Node guest with a 1280x720 GPU:

| Test | Result |
|---|---|
| Set a mode, then flip between two buffers 180 times | 59.7 flips per second |
| Set a mode on `/dev/fb0`, then write a pattern with `pwrite()` | the host shows it correctly |

Without this change the same options drop the driver: `DRM_VIRTIO_GPU` can't be selected. A debug build with these options also compiles.

An earlier version, with `vm_map_ram()` changed too and the options on in defconfig, passed tombl/distro's 125 guest integration tests, its LTP filesystem test, its kcmp kselftest and its 16 Chromium tests. I have not repeated those on this version.

## Cost of turning it on

| `vmlinux.wasm`, on `wasm` at `1924d3a0aac8` | Off | On | Growth |
|---|---|---|---|
| Uncompressed | 5,612,122 | 6,133,950 | 521,828 bytes (9.3%) |
| gzip | 1,918,169 | 2,102,948 | 184,779 bytes (9.6%) |
| Brotli, level 11 | 1,523,246 | 1,666,548 | 143,302 bytes (9.4%) |

**Every machine of such a build pays this, also those without a display**, because the kernel is one file without modules.

## Risks

- **It conflicts with Linux 7.4** (https://github.com/tombl/linux/pull/111) in `drivers/gpu/drm/Kconfig`, on one line. Whichever lands second drops `&& MMU` again.
- **The screen stays off until a program sets a mode or unblanks it**, for example with `echo 0 > /sys/class/graphics/fb0/blank`. Normally the text console does that.
- **Programs can't draw into the driver's own buffers**, because that takes `mmap()`. They can use `/dev/fb0`, or buffers of their own with udmabuf, which is separate work.
- **2D only.** OpenGL is separate work.

It adds and removes no host import.
