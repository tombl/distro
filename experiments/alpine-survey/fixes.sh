#!/usr/bin/env bash
# Rebuilds what one fix should unlock with that fix alone. usage: fixes.sh ROOT GO
cd "$1"; go=$2
one() { "$go" fixes.log "TAG=fix-$1" "LW_FIX=$2" WORKERS=1 JOBS=2 LIMIT=420 -- "${@:3}"; }
one sdk sdk cjson brotli libjpeg-turbo libcbor libxext libxi libxrandr libxinerama libdaemon
one flags flags libeconf libsepol iputils
one symver symver attr libaio pciutils
one shared shared lz4 argon2 p11-kit
one gcc gccname bzip2
one predef predef libedit
