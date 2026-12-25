#!/bin/sh
# kbuild.sh <outdir> <make targets>: incremental kernel build in the linux recipe's environment
O=/home/user/workspace/$1; shift
cd /home/user/workspace/repo && exec nix develop .#linux -c make -C /home/user/workspace/${SRC:-repos/linux} O=$O -j8 HOSTCC=/nix/store/aa0fqrgffl8ijza9mmx9apxy973215wz-clang-wrapper-22.1.8/bin/clang "$@"
