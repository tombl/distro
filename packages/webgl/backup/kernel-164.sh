#!/bin/bash
# kernel-164.sh OUT [extra scripts/config args]: builds ../repos/linux-164 in its own tree
OUT=$1; shift; export EXTRA="$*"
cd /home/user/workspace/repos/linux-164
nix develop /home/user/workspace/repo#linux -c bash -c '
  HOSTCC=$(ls -d /nix/store/*clang-wrapper-22*/bin/clang | head -1)
  m() { make -j4 HOSTCC=$HOSTCC "$@"; }
  m defconfig && bash scripts/config --enable VIRTIO_MENU --enable DRM --enable DRM_VIRTIO_GPU --enable FB --disable FRAMEBUFFER_CONSOLE $EXTRA &&
  m olddefconfig && m vmlinux.wasm' && install -D -m644 vmlinux.wasm $OUT
echo "exit $?"; grep -E "CONFIG_(DRM|DRM_VIRTIO_GPU|FB|UDMABUF|FRAMEBUFFER_CONSOLE)[= ]" .config; ls -la drivers/gpu/drm/virtio/virtgpu_prime.o; ls -la $OUT; echo FINISHED
