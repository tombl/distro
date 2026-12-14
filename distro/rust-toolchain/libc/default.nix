{ lib, pkgs }:

let
  fetchCrateSource = import ../../rust-crate-source.nix { inherit pkgs; };

  # One patch per upstream layout. 0.2.179 introduced musl time64 symbol
  # redirects and 0.2.185 separated those redirects from 64-bit time_t.
  # Lowland has always used time64, so only the layout changes apply.
  patchesFor =
    version:
    let
      before = lib.versionOlder version;
    in
    lib.optional (before "0.2.190") ./time64-socket.patch
    ++ [
      (
        if before "0.2.179" then
          ./0.2.177.patch
        else if before "0.2.185" then
          ./0.2.179.patch
        else if before "0.2.190" then
          ./0.2.185.patch
        else
          ./0.2.190.patch
      )
    ]
    ++ lib.optionals (!before "0.2.185") [
      ./sched.patch
      ./timespec.patch
    ]
    ++ [ ./wasm32-linux.patch ];

  prepare =
    version: hash:
    let
      upstream = fetchCrateSource {
        name = "libc";
        inherit version hash;
      };
    in
    pkgs.runCommand "libc-${version}-wasm32-linux"
      {
        inherit (upstream) passthru;
        nativeBuildInputs = [ pkgs.patch ];
      }
      ''
        cp -r ${upstream} "$out"
        chmod -R u+w "$out"
        ${lib.concatMapStrings (patch: ''
          patch --batch --forward --fuzz=0 --no-backup-if-mismatch -p1 -d "$out" < ${patch}
        '') (patchesFor version)}
        install -m644 ${./wasm32.rs} "$out/src/unix/linux_like/linux/musl/b32/wasm32.rs"
      '';
in
lib.mapAttrs prepare (import ./releases.nix)
