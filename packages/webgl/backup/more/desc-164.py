p='/tmp/164-new.md'
s=open(p).read()
def rep(a,b):
    global s
    assert s.count(a)==1,a; s=s.replace(a,b)
rep("**CI doesn't test this change yet.** `wasm` can't build virtio-gpu until https://github.com/tombl/linux/pull/162 lands, so a green run here only shows that nothing else broke. The two merge cleanly in either order.",
"""**CI here doesn't compile this change, even once https://github.com/tombl/linux/pull/162 lands.** That PR lets virtio-gpu build on `wasm` but leaves it out of `defconfig`, because optional features are chosen where the kernel is built. A green run only shows that nothing else broke. The two merge cleanly in either order.

To compile it, merge #162 and run:

```sh
make defconfig
bash scripts/config --enable VIRTIO_MENU --enable DRM --enable DRM_VIRTIO_GPU --enable FB --disable FRAMEBUFFER_CONSOLE
make olddefconfig
make vmlinux.wasm
```""")
a=s.index("Both kernels are today's `wasm`"); b=s.index("## Risks")
s=s[:a]+"""Both kernels are `wasm` at be70ec941bbf with https://github.com/tombl/linux/pull/162 (6ff0347e53a6) and the later `gui/udmabuf` branch (76b108ada8ed) merged in, built with the options above plus `UDMABUF`. The host code is that of https://github.com/tombl/distro/pull/613. "After" adds this commit. `gui/udmabuf` is needed because only a buffer that comes from another driver takes this path.

With only https://github.com/tombl/linux/pull/162 and this commit, the kernel builds with the options above, boots, and shows what a program writes to `/dev/fb0` once the screen is on. OpenGL can't start there: `eglCreateContext()` returns an error, because its answers need udmabuf.

"""+s[b:]
open(p,'w').write(s)
