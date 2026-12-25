# A disk whose test exits 3: the harness must report "fail".
let
  flake = builtins.getFlake "git+file://${builtins.getEnv "REPO"}";
  scope = flake.legacyPackages.${builtins.currentSystem};
in
scope.vm-test.testDisk {
  name = "control";
  init = builtins.toFile "control" "#!/bin/busybox sh\nexit 3\n";
  contents = [ scope.busybox ];
  format = "ext4";
}
