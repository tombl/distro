# The Go toolchain for linux/wasm is a native compiler whose forked linker and
# runtime know the target. Keep the compiler on the build platform and teach
# nixpkgs' ordinary module builder about the wasm stdenv and target variables;
# building Go itself with GOOS=linux GOARCH=wasm would incorrectly try to make
# the host cmd/* tools into wasm executables.
{
  lib,
  pkgs,
  src ? pkgs.fetchFromGitHub {
    owner = "tombl";
    repo = "go";
    rev = "dde96cd703e7dcf8db00364b49cb6b7038b3b6db";
    hash = "sha256-rIuEUOHknvHn+Q6tZui+Wpk5JKtRiH6ZDmbVJxuh5Zc=";
  },
}:

pkgs.go_1_27.overrideAttrs (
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

    # The native Go tests in nixpkgs use its own package scope.
    passthru = previousAttrs.passthru // {
      tests = { };
    };
    meta = previousAttrs.meta // {
      badPlatforms = [ lib.systems.inspect.patterns.isWasm ];
    };
  }
)
