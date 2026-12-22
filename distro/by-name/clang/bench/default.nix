# Compiler benchmark fixtures: a writable root disk that runs guest-bench.sh as
# /init, and the same inputs for the native comparison. The host runner
# (run-bench.mjs) and native-bench.sh are run by hand outside the sandbox,
# since timing inside a Nix build is neither stable nor the point.
{
  pkgs,
  mkImage,
  busybox,
  make,
  clang,
  zlib,
  sdk,
  platform,
}:

let
  sqliteAmalgamation = pkgs.fetchzip {
    url = "https://sqlite.org/2025/sqlite-amalgamation-3500400.zip";
    hash = "sha256-vLUvLKTCy+x0q1lNt+xozxZtB/QX4wVPQfb7czjVvJo=";
  };

  # One self-contained translation unit: sqlite3.c preprocessed against the
  # guest sysroot, so guest and native compiles read identical input and no
  # headers. The defines are the sqlite3 package's: wasm has no mmap.
  inputs = pkgs.runCommand "clang-bench-inputs" { nativeBuildInputs = [ sdk ]; } ''
    mkdir $out
    ${platform.targetTriple}-cc -E -P -DSQLITE_OMIT_WAL=1 -DSQLITE_MAX_MMAP_SIZE=0 ${sqliteAmalgamation}/sqlite3.c -o $out/sqlite3.i
    cp ${./hello.c} $out/hello.c
    tar -czf $out/zlib.tar.gz -C ${zlib.src} --transform 's,^\.,zlib-${zlib.version},' .
  '';
in
{
  inherit inputs;

  disk = mkImage {
    name = "clang-bench";
    packages = [
      busybox
      make
      clang
    ];
    format = "ext4";
    size = "2G";
    files = {
      "/init" = {
        source = ./guest-bench.sh;
        mode = "0755";
      };
      "/bench/hello.c" = "${inputs}/hello.c";
      "/bench/sqlite3.i" = "${inputs}/sqlite3.i";
      "/bench/zlib.tar.gz" = "${inputs}/zlib.tar.gz";
    };
  };
}
