let
  R = "/home/user/workspace/repo/.amp/in";
  d = builtins.getFlake "git+file://${R}/wt-d564";
  s = d.legacyPackages.x86_64-linux;
  bin = s.stdenv.mkDerivation { pname = "bench"; version = "0"; src = builtins.path { path = "${R}/orb-backup/files/files.c"; name = "files.c"; }; dontUnpack = true;
    buildPhase = "$CC -O2 -Wl,--fatal-warnings -o bench $src"; installPhase = "install -Dm755 bench $out/bin/bench"; };
in {
  disk = s.vm-test.testDisk { name = "bench"; init = "${bin}/bin/bench"; contents = [ bin ]; format = "ext4"; };
  initramfs = s.vm-test.bootInitramfs; runner = s.vm-test.runner; machine = s.jsPackages.lowland.machine; node = d.inputs.nixpkgs.legacyPackages.x86_64-linux.nodejs_26;
}
