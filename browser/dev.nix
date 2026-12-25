# REPO=... nix build --impure -f dev.nix --argstr script /path : a guest with zig and clang running a script
{ script, size ? "700M", zig ? null, sources ? null }:
let
  flake = builtins.getFlake "git+file://${builtins.getEnv "REPO"}";
  scope = flake.legacyPackages.${builtins.currentSystem};
in
scope.vm-test.testDisk {
  name = "dev";
  init = builtins.path { path = script; name = "script"; };
  inherit size;
  contents = [ scope.busybox scope.clang ];
  files = (if sources == null then { } else { "/usr/src/sources.tar".source = builtins.path { path = sources; name = "sources.tar"; }; })
    // (if zig == null then { } else { "/usr/src/zig.tar".source = builtins.path { path = zig; name = "zig.tar"; }; });
  format = "ext4";
}
