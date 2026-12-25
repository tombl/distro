let
  d = builtins.getFlake "git+file:///home/user/workspace/repo";
  p = d.legacyPackages.x86_64-linux;
  busy = p.stdenv.mkDerivation {
    pname = "busy"; version = "0"; dontUnpack = true;
    buildPhase = "$CC -O2 -pthread -o busy ${./busy.c}; $CC -O2 -pthread -o bench ${./bench.c}";
    installPhase = "mkdir -p $out/bin; cp busy bench $out/bin/";
  };
  mk = format: size: packages: p.mkImage {
    name = "busy-rootfs"; label = "LOWLAND_ROOT"; inherit format size; packages = packages ++ [ busy ];
    files."/etc/resolv.conf" = builtins.toFile "resolv.conf" "";
  };
in {
  erofs = mk "erofs" "256M" [ p.busybox p.python3 p.bash ];
  ext4 = mk "ext4" "64M" [ p.busybox ];
}
