{
  buildPackages,
  go-compat,
  lib,
  platform,
  stdenv,
}:

let
  nativeGo = buildPackages.go-toolchain;
  # buildGoModule reads these attributes from its `go` argument. Adding them
  # to the derivation value does not rebuild the native compiler for the target.
  targetGo = nativeGo // {
    inherit (platform.system.go) GOOS;
    # nixpkgs maps wasm32 platforms to Go's 64-bit GOARCH=wasm; the port is
    # the ILP32 GOARCH=wasm32.
    GOARCH = "wasm32";
    CGO_ENABLED = 0;
    meta = nativeGo.meta // {
      platforms = [ platform.system.system ];
      badPlatforms = [ ];
    };
  };

in
{
  goEnv = {
    inherit (targetGo) GOOS GOARCH;
    CGO_ENABLED = toString targetGo.CGO_ENABLED;
    GOTOOLCHAIN = "local";
    GOWASMPORTS = "${go-compat}";
  };

  # Fetch the original modules into an offline proxy. cmd/go then verifies
  # go.sum and selects the same sources as an interactive SDK build.
  buildGoModule = lib.extendMkDerivation {
    constructDrv = buildPackages.buildGo127Module.override {
      go = targetGo;
      inherit stdenv;
    };
    extendDrvArgs = _: args: {
      proxyVendor = args.proxyVendor or (args.vendorHash != null);
      GOWASMPORTS = args.GOWASMPORTS or go-compat;
      # Go's linker handles stripping. llvm-strip rejects Go's Wasm sections.
      dontStrip = args.dontStrip or "1";
    };
  };
}
