{
  pkgs,
  stdenv,
  src ? pkgs.fetchzip {
    url = "https://gitlab.alpinelinux.org/alpine/apk-tools/-/archive/b5a31c0d865342ad80be10d68f1bb3d3ad9b0866/apk-tools-b5a31c0d865342ad80be10d68f1bb3d3ad9b0866.tar.gz";
    hash = "sha256-iuJFgsn4yfQYqichMVhnOHFYj+5xPZYnXaCW0ZkKbRU=";
  },
  openssl,
  zlib,
}:

stdenv.mkDerivation {
  pname = "apk-tools";
  version = "3.0.5";
  inherit src;

  patches = [
    ../../../packages/lowland/src/pkgs/apk-tools/patches/callback-clone.patch
    ../../../packages/lowland/src/pkgs/apk-tools/patches/no-mmap.patch
  ];

  nativeBuildInputs = [
    pkgs.meson
    pkgs.ninja
    pkgs.pkg-config
    pkgs.lua5_3
  ];

  # libfetch is bundled. zlib implements v2 gzip and the deflate compression
  # used by this distro's v3 repository; OpenSSL supplies signatures and HTTPS.
  buildInputs = [
    openssl
    zlib
  ];

  mesonFlags = [
    "-Darch=wasm32"
    "-Ddefault_library=static"
    "-Dprefer_static=true"
    "-Ddocs=disabled"
    "-Dhelp=enabled"
    "-Dlua=disabled"
    "-Dlua_bin=lua"
    "-Dpython=disabled"
    "-Dtests=disabled"
    "-Dzstd=disabled"
  ];

  # Meson surrounds mutually-referencing static archives with the ELF/GNU ld
  # --start-group spelling. wasm-ld resolves archive cycles itself and does not
  # accept those two options.
  postConfigure = ''
    substituteInPlace build.ninja \
      --replace-fail ' -Wl,--start-group ' ' ' \
      --replace-fail ' -Wl,--end-group' ' '
  '';

  # The executable is statically linked, but libfetch still needs the default
  # trust store for HTTPS repositories at runtime. Keep that shared payload in
  # its own APK so OpenSSL and apk-tools never contend for file ownership.
  passthru.apk.depends = [ "ca-certificates" ];
}
