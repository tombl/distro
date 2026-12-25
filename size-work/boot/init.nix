let d = builtins.getFlake "git+file:///home/user/workspace/repo/.amp/in/wt-distro"; s = d.legacyPackages.x86_64-linux;
in s.stdenv.mkDerivation { pname = "boot-init"; version = "0"; dontUnpack = true;
  src = builtins.path { path = "/home/user/workspace/repo/.amp/in/orb-backup/boot/init.c"; name = "init.c"; };
  buildPhase = "$CC -O2 -Wl,--fatal-warnings -o init $src"; installPhase = "install -Dm755 init $out/init"; }
