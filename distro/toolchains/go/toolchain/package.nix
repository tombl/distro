# The Go toolchain for linux/wasm is a native compiler whose forked linker and
# runtime know the target. Keep the compiler on the build platform and teach
# nixpkgs' ordinary module builder about the wasm stdenv and target variables;
# building Go itself with GOOS=linux GOARCH=wasm would incorrectly try to make
# the host cmd/* tools into wasm executables.
{
  go-compat,
  lib,
  pkgs,
  platform,
  stdenv,
  src ? pkgs.fetchFromGitHub {
    owner = "tombl";
    repo = "go";
    rev = "dde96cd703e7dcf8db00364b49cb6b7038b3b6db";
    hash = "sha256-rIuEUOHknvHn+Q6tZui+Wpk5JKtRiH6ZDmbVJxuh5Zc=";
  },
}:

let
  nativeGo = pkgs.go_1_27.overrideAttrs (
    _finalAttrs: previousAttrs: {
      pname = "go-wasm-linux";
      version = "1.27.0-port-dde96cd703";
      inherit src;

      # Undo host-specific nixpkgs data-path substitutions for binaries that
      # will execute inside the FHS guest. The tagged source carries VERSION.
      postPatch = (previousAttrs.postPatch or "") + ''
        # nixpkgs patches its native Go runtime to use immutable database paths.
        # Those paths must not become runtime dependencies of FHS guest
        # binaries installed through APK.
        substituteInPlace src/net/lookup_unix.go \
          --replace-fail '${pkgs.iana-etc}/etc/protocols' '/etc/protocols'
        substituteInPlace src/net/port_unix.go \
          --replace-fail '${pkgs.iana-etc}/etc/services' '/etc/services'
        substituteInPlace src/mime/type_unix.go \
          --replace-fail '${pkgs.mailcap}/etc/mime.types' '/etc/mime.types'
        substituteInPlace src/time/zoneinfo_unix.go \
          --replace-fail '${pkgs.tzdata}/share/zoneinfo/' '/usr/share/zoneinfo/'
      '';
    }
  );

  # buildGoModule reads these attributes from its `go` argument. Adding them
  # to the derivation value does not rebuild the native compiler for the target.
  targetGo = nativeGo // {
    inherit (platform.system.go) GOOS GOARCH;
    CGO_ENABLED = 0;
    meta = nativeGo.meta // {
      platforms = [ platform.system.system ];
    };
  };

  # Fetch the original modules into an offline proxy. cmd/go then verifies
  # go.sum and selects the same sources as an interactive SDK build.
  buildGoModule = lib.extendMkDerivation {
    constructDrv = pkgs.buildGo127Module.override {
      go = targetGo;
      inherit stdenv;
    };
    extendDrvArgs = _: args: {
      proxyVendor = args.proxyVendor or (args.vendorHash != null);
      GOWASMPORTS = args.GOWASMPORTS or go-compat.ports;
      # Go's linker handles stripping. llvm-strip rejects Go's Wasm sections.
      dontStrip = args.dontStrip or "1";
    };
  };
in
{
  package = nativeGo;
  inherit src targetGo buildGoModule;
}
