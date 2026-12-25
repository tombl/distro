#!/bin/bash
# kbuild.sh <kernel tree>: incremental build with the distro toolchain, in nix develop
cd /home/user/workspace/distro-74 && nix develop .#linux -c bash -c "cd $1 && export KBUILD_BUILD_USER=nixbld KBUILD_BUILD_HOST=localhost && M=\"make -j4 HOSTCC=/nix/store/aa0fqrgffl8ijza9mmx9apxy973215wz-clang-wrapper-22.1.8/bin/clang\"; \$M defconfig && \$M vmlinux.wasm"
