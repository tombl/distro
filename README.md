Backup of scratch work for the display and input branches (`gui/*`). Not for merging.

- `scratch/guest`, `scratch/wl`, `scratch/musl-memfd`: guest test programs, such as `dumbtest.c` (page flips), `gputest.c` (udmabuf) and `memfdhdr.c`.
- `scratch/*.mjs`, `scratch/*.sh`: build, boot and browser scripts. Their paths are those of the machine they ran on.
- `scratch/pr`: pull request texts and `notes.md`, with links to conversations removed.
- `scratch/patches`, `ports`: changes to the kernel, the host and the ported programs.
- `screenshots`: what the display showed.
- `HANDOVER.md`: start here.
- `results`: logs of the builds and test runs, and the kernel configs measured. `scratch/decl`, `scratch/linkorder`: small C probes for musl's declarations and the linker.

## Commands

The scripts have the paths of the machine they ran on (`/home/user/workspace/...`) written in, and `kbuild-src.sh` a Nix store path. Edit those first; they have not run anywhere else. Out-of-tree kernel builds need `ports/linux-out-of-tree-build.patch`.

    # kernel with the display; add --enable UDMABUF, or --enable INPUT_EVDEV --enable VIRTIO_INPUT
    scratch/split.sh split-gpu "" --enable VIRTIO_MENU --enable DRM --enable DRM_VIRTIO_GPU --enable FB --disable FRAMEBUFFER_CONSOLE
    # guest tests: build-guest.sh, then mkcpio.sh <out.cpio>; then boot in Node
    nix develop -c node scratch/drm613.mjs <vmlinux.wasm> <cpio> <out.ppm> '<guest command>' '<end regex>'
    # suites, in a checkout of gui/device-gpu or gui/device-input, one at a time
    nix build .#checks.x86_64-linux.lowland-check-tests-integration -L
    nix build .#checks.x86_64-linux.browser-tests-check-chromium -L    # also firefox, webkit

`drm613.mjs` needs a built checkout of distro 036ac6b60f33 with `ports/distro-613-devices.patch`. Guest commands: `dumbtest`, `gputest 180 hold`, `fbtest`, `memfdtest`. All rules and PR texts: `scratch/pr`.
