# The files of low.land that need no root filesystem: `live` is the website, and
# `installed` is what a system that boots from its own disk gets. build.ts
# makes the rest of the site from these.
{
  callPackage,
  pkgs,
}:

let
  opfsDiskWorker = callPackage ./opfs-disk-worker.nix { };
  assets = callPackage ./assets.nix { inherit opfsDiskWorker; };
  files = bootMode: callPackage ./files.nix { inherit assets bootMode; };
in
pkgs.runCommand "site" { passthru = { inherit assets opfsDiskWorker; }; } ''
  mkdir $out
  cp -r ${files "live"} $out/live
  chmod u+w $out/live
  cp ${./service-worker.js} $out/live/service-worker.js
  cp ${./_headers} $out/live/_headers
  cp -r ${files "installed"} $out/installed
''
