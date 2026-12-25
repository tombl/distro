#!/bin/sh
# Builds kmscube, unmodified. Needs what build.sh needs, plus KMSCUBE, a
# checkout, and LIBDRM. Leaves out the shadertoy mode, which maps a file.
# shellcheck disable=SC2086
set -eu
cd "$(dirname "$0")"
sources=
for name in common cube-smooth cube-gears cube-tex drm-atomic drm-common drm-legacy drm-offscreen \
  esTransform frame-512x512-NV12 frame-512x512-RGBA kmscube perfcntrs; do
  sources="$sources $KMSCUBE/$name.c"
done
$GUEST_CC -std=gnu99 -O2 -I"$GL_HEADERS" -I"$GBM_HEADERS" -I"$LIBDRM/include" -I"$LIBDRM/include/libdrm" \
  -o ../build/kmscube $sources -L../build -L"$LIBDRM/lib" -lgbm -lEGL -lGLESv2 -ldrm -lm
