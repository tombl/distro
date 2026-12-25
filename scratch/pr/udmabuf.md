A program can now draw into ordinary memory that the display shows directly. It writes pixels to a memfd, wraps that with `/dev/udmabuf`, and hands it to virtio-gpu. This is how a Wayland compositor gets its picture on screen without `mmap()`.

The kernel's own udmabuf driver does this, and only its `mmap()` path needs an MMU. It also rejected every memfd: it checked for a tmpfs or hugetlbfs file, and without an MMU a memfd is a ramfs file. That check is redundant, because any other file has no seals and is refused with the same `EBADFD`.

## Proof

The same C test, in a Node guest with a 1280x720 GPU, on the host code of https://github.com/tombl/distro/pull/613:

| | Only the Kconfig line removed | This branch |
|---|---|---|
| Wrap a memfd sealed against shrinking | "File descriptor in bad state" | works |
| Wrap a memfd without that seal | "File descriptor in bad state" | refused, "Invalid argument", as on Linux |
| Show two such buffers in turn, redrawing the whole frame each time | can't be reached | 180 flips at 60 per second; the last frame is correct |

Copying a full 1280x720 frame into the buffer takes 0.6 to 0.8 ms.

The kernel grows from 6,948,527 to 6,953,146 bytes (gzipped, from 2,383,506 to 2,384,950).

There is no change to the host.
