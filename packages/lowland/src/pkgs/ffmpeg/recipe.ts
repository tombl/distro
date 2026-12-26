// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Every codec, container and filter FFmpeg has of its own, and five encoders
// from other projects. FFmpeg has WebAssembly SIMD for HEVC only: the rest
// is C that Clang vectorises.
//
// There is no display, sound card or camera, so no ffplay, and the only device
// is lavfi, which reads from a filter graph. V4L2 codecs are devices too.
export default /* @__PURE__ */ lib.pkg(
  ({
    pkgconf = pkgs.pkgconf(),
    zlib = pkgs.zlib(),
    x264 = pkgs.x264(),
    libvpx = pkgs.libvpx(),
    opus = pkgs.opus(),
    lame = pkgs.lame(),
    libwebp = pkgs.libwebp(),
    openssl = pkgs.openssl(),
  }) => ({
    name: "ffmpeg",
    version: pin.version,
    description: "Convert, filter and inspect audio and video",
    // Most of it is under the LGPL. x264 and some filters are under the GPL, and
    // OpenSSL's license is only compatible with version 3.
    license: "GPL-3.0-or-later",
    src: lib.source(pin),
    buildDeps: [pkgconf, zlib, x264, libvpx, opus, lame, libwebp.dev, openssl.dev],
    cache: lib.ccache(),
    // Reference frames and per-thread buffers for 4K video need over 1 GiB.
    maxMemory: 2 * 1024 ** 3,
    build: `
    ./configure --prefix=/usr --arch=wasm32 --target-os=linux --cc=cc \\
      --disable-doc --disable-debug --disable-stripping \\
      --disable-ffplay --disable-devices --enable-indev=lavfi --disable-v4l2-m2m \\
      --enable-gpl --enable-version3 --enable-openssl --enable-libwebp \\
      --enable-libx264 --enable-libvpx --enable-libopus --enable-libmp3lame \\
      --pkg-config-flags=--static --extra-cflags=-msimd128
    make -j"$CORES"
    install -Dm755 ffmpeg "$out/usr/bin/ffmpeg"
    install -Dm755 ffprobe "$out/usr/bin/ffprobe"
  `,
  }),
);
