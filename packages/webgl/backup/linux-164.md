An OpenGL program in a guest gets its answers back, such as `glReadPixels()` and `glGetString()`, and two programs can share a drawn buffer. Without this, the host refuses every command that names a buffer imported from a dma-buf.

virtio-gpu tells the host which 3D context may use a buffer when a program opens it. Imported buffers were the one kind that skipped this, because their function table had no `open` and `close`. This adds the same two functions that the driver's other buffers use.

**CI here doesn't compile this change, even once https://github.com/tombl/linux/pull/162 lands.** That PR lets virtio-gpu build on `wasm` but leaves it out of `defconfig`, because optional features are chosen where the kernel is built. A green run only shows that nothing else broke. The two merge cleanly in either order.

To compile it, merge #162 and run:

```sh
make defconfig
bash scripts/config --enable VIRTIO_MENU --enable DRM --enable DRM_VIRTIO_GPU --enable FB --disable FRAMEBUFFER_CONSOLE
make olddefconfig
make vmlinux.wasm
```

## Proof

I ran the same programs on the same host with two kernels, which differ only by this commit. The guest ran in Chromium with software WebGL.

| Test | Before | After |
|---|---|---|
| `glGetString()` | empty | the version, vendor and renderer |
| `glReadPixels()` at 1280x720 | wrong pixels | pixels match |
| `glMapBufferRange()` | 63 wrong bytes | 0 wrong bytes |
| Two programs sharing drawn buffers | fails: the framebuffer is incomplete | 0 of 204 pixels wrong |

Both kernels are `wasm` at be70ec941bbf with https://github.com/tombl/linux/pull/162 (6ff0347e53a6) and the later `gui/udmabuf` branch (76b108ada8ed) merged in, built with the options above plus `UDMABUF`. The host code is that of https://github.com/tombl/distro/pull/613. "After" adds this commit. `gui/udmabuf` is needed because only a buffer that comes from another driver takes this path.

With only https://github.com/tombl/linux/pull/162 and this commit, the kernel builds with the options above, boots, and shows what a program writes to `/dev/fb0` once the screen is on. OpenGL can't start there: `eglCreateContext()` returns an error, because its answers need udmabuf.

## Risks

- **2D displays are unaffected.** Both functions do nothing with buffers unless the host offers 3D, and no host on tombl/distro's main does.
- **Nothing uses it until the OpenGL host and libraries land** in tombl/distro. There is no change to the host here.

## Upstream Linux

**Stock Linux has the same gap, and no upstream commit fixes it.** Mainline (a79543c10b20, 24 December 2026), 7.4, linux-next and the DRM development branches still have no `open` or `close` for imported buffers. Whether a program can reach the bug depends on the version:

| Stock version | Importing another driver's buffer when the host offers 3D |
|---|---|
| 7.0 and earlier | refused |
| 7.1 and 7.2 | allowed, and hits this bug |
| 7.3 and 7.4 | refused again |

7.1 allowed the import in [df4dc947c46b](https://git.kernel.org/torvalds/c/df4dc947c46b). 7.3 reverted that in [1e3b08de6327](https://git.kernel.org/torvalds/c/1e3b08de6327), because virglrenderer, the usual host for 3D, can't use buffers made of guest memory.

**We shouldn't take the revert instead of this change.** It avoids the bug by refusing the import that OpenGL's answers depend on. I added its check to our 7.1.5 kernel, on top of this change: `eglCreateContext()` fails and none of the OpenGL test programs work. The same kernel without the check passes them all.

**https://github.com/tombl/linux/pull/111 (Linux 7.4) will need one more change.** It contains the revert, so OpenGL there needs this commit and the import allowed again, ideally only for hosts that can use guest memory. This commit merges into that branch without conflicts; I haven't built or run the two together. The author of the 7.1 change has [proposed a virtio-gpu feature flag](https://lore.kernel.org/virtio-comment/20260903021442.423274-1-val@invisiblethingslab.com/) that would let a host say it can.

I haven't sent anything upstream.

