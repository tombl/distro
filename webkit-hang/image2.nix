# image.nix, from the checkout of distro#698 instead of main
let
  d = builtins.getFlake "git+file:///home/user/workspace/wt/distro";
  p = d.legacyPackages.x86_64-linux;
  busy = p.stdenv.mkDerivation {
    pname = "busy"; version = "0"; dontUnpack = true;
    buildPhase = "$CC -O2 -pthread -o busy ${./busy.c}";
    installPhase = "mkdir -p $out/bin; cp busy $out/bin/";
  };
in p.mkImage { name = "busy-rootfs"; label = "LOWLAND_ROOT"; format = "erofs"; size = "256M"; packages = [ p.busybox p.python3 p.bash busy ]; files."/etc/resolv.conf" = builtins.toFile "resolv.conf" ""; }
