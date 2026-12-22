# Use a writable overlay

Give each machine its own writable view of an immutable disk. In the
[guest session example](guest.md), replace the steps from creating
`/system` through entering the root with these calls.

```js
await guest.fs.mkdir("/base")
await guest.mount("/dev/disk/by-id/virtio-system", "/base", { type: "erofs", flags: MountFlags.RDONLY })

await guest.fs.mkdir("/rw")
await guest.mount("tmpfs", "/rw", { type: "tmpfs" })
await guest.fs.mkdir("/rw/upper")
await guest.fs.mkdir("/rw/work")

await guest.fs.mkdir("/system")
await guest.mount("overlay", "/system", {
  type: "overlay",
  data: "lowerdir=/base,upperdir=/rw/upper,workdir=/rw/work",
})
await guest.enterRoot("/system")
```

OverlayFS takes paths. Mount the lower layers first. To add a package disk,
mount it read-only at `/packages`, then use `lowerdir=/packages:/base`.
The leftmost layer wins. Choose staging paths without commas, colons or
backslashes so the kernel can parse the option string unambiguously.

The upper and initially empty work directories must be separate directories
on the same writable filesystem. This example uses tmpfs, so changes vanish
when the machine exits. For persistent changes, use a writable ext4 disk at
`/rw` and reuse its upper directory on subsequent boots. Shut down cleanly
and verify the exit before reusing storage.

For a data overlay, choose a mount point in the running system and omit
`enterRoot`. To replace the system root, make sure the merged tree includes
`dev`, `sys` and `proc` directories before entering it.
