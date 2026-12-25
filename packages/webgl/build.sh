#!/bin/sh
# Builds the guest libraries and the host module.
#   GL_XML     Khronos' gl.xml
#   GL_HEADERS a directory with EGL, GLES2, GLES3, KHR and drm-uapi: Mesa's include
#   GBM_HEADERS a directory with gbm.h: Mesa's src/gbm/main
#   GUEST_CC, GUEST_AR, EMCC
set -eu
cd "$(dirname "$0")"
out=${1:-build}
mkdir -p "$out"
node generate.mjs "$GL_XML" guest/encode.gen.h host/decode.gen.js
for file in gles egl transport drm gbm; do
  "$GUEST_CC" -O2 -Wall -Wextra -Werror -Wno-unused-function -Wno-pointer-to-int-cast \
    -Wno-int-to-pointer-cast -I"$GL_HEADERS" -I"$GBM_HEADERS" -c "guest/$file.c" -o "$out/$file.o"
done
rm -f "$out"/lib*.a
"$GUEST_AR" rcs "$out/libGLESv2.a" "$out/gles.o" "$out/transport.o" "$out/drm.o"
"$GUEST_AR" rcs "$out/libEGL.a" "$out/egl.o"
"$GUEST_AR" rcs "$out/libgbm.a" "$out/gbm.o"
echo 'int main(void) { return 0; }' >"$out/empty.c"
"$EMCC" "$out/empty.c" -O2 -o "$out/lowland-gl.mjs" \
  --js-library host/decode.gen.js --js-library host/lowland-gl.js \
  -sMIN_WEBGL_VERSION=2 -sMAX_WEBGL_VERSION=2 -sGL_ENABLE_GET_PROC_ADDRESS=0 \
  -sMODULARIZE -sEXPORT_ES6 -sENVIRONMENT=web,worker -sINITIAL_MEMORY=64MB \
  -sEXPORTED_FUNCTIONS=_main -sDEFAULT_LIBRARY_FUNCS_TO_INCLUDE='$lg,$lg_decode' \
  -sGL_SUPPORT_AUTOMATIC_ENABLE_EXTENSIONS=1 -sWASM_BIGINT
