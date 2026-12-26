# What packages/lowland/src/pkgs builds everything else with, as one EROFS image
# each: Clang with musl and libc++, BusyBox, and Rust. Rust has no C tools: Clang
# links its programs and compiles the C in crates. contributing.md says how to
# put them in your store.
{
  busybox,
  cargo,
  clang,
  pkgs,
  platform,
  rustc,
}:

let
  # Links are kept apart from the store's own, which may share equal files.
  image = name: package: ''
    cp --archive --no-preserve=links,ownership ${package} ${name}
    chmod --recursive u+w ${name}
    rm --recursive --force ${name}/nix-support
    mkfs.erofs --all-root --all-time -T 0 -U 00000000-0000-0000-0000-000000000000 -x-1 \
      $out/${name}.erofs ${name}
  '';
  # The recipes install everything in /usr.
  merged-busybox = pkgs.runCommand "busybox-usr" { } ''
    mkdir --parents $out/usr/bin
    cp ${busybox}/bin/busybox $out/usr/bin/
    for link in $(find ${busybox}/ -type l -printf '%f\n'); do
      ln --symbolic busybox $out/usr/bin/$link
    done
  '';
  rust = pkgs.runCommand "rust-usr" { } ''
    lib=usr/lib/rustlib/${platform.targetTriple}/lib
    install -D --target-directory $out/usr/bin ${cargo}/usr/bin/cargo ${rustc}/usr/bin/rustc
    ln --symbolic rustc $out/usr/bin/rustdoc
    install -D --mode 644 --target-directory $out/$lib ${rustc}/$lib/*
    # The empty crate the standard library was built for.
    rm $out/$lib/libsysroot_build*.rlib
  '';
in
pkgs.runCommand "build-seed"
  {
    nativeBuildInputs = [ pkgs.erofs-utils ];
  }
  ''
    mkdir $out
    ${image "clang" clang}
    ${image "busybox" merged-busybox}
    ${image "rust" rust}
  ''
