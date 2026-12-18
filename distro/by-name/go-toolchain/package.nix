# The Go toolchain for linux/wasm32 is a native compiler whose forked linker and
# runtime know the target. Keep the compiler on the build platform and teach
# nixpkgs' ordinary module builder about the wasm stdenv and target variables;
# building Go itself with GOOS=linux GOARCH=wasm32 would incorrectly try to make
# the host cmd/* tools into wasm executables.
{
  buildGoModule,
  busybox,
  lib,
  pkgs,
  vm-test,
  src ? pkgs.fetchFromGitHub {
    owner = "tombl";
    repo = "go";
    rev = "7e44fe847e630b99924e48eb1b869029215be0ff";
    hash = "sha256-M/NY+9ceGc15foxEpjfg+TTbJlzHa019ATew6bPMO6c=";
  },
}:

let
  # The port's own integration suite: a plain `go test` binary covering the
  # runtime surface most likely to regress across compiler, kernel and
  # process-ABI changes, plus the programs its exec tests start.
  integration = buildGoModule {
    pname = "go-integration";
    version = "0.0.0";
    src = ./tests/integration;
    vendorHash = null;

    buildPhase = ''
      runHook preBuild
      go test -c -ldflags=-buildid= -o go-integration.test .
      go build -ldflags=-buildid= -o child ./testdata/child.go
      go build -ldflags=-buildid= -o grandchild ./testdata/grandchild.go
      runHook postBuild
    '';

    installPhase = ''
      runHook preInstall
      mkdir -p $out/bin
      install -m755 go-integration.test child grandchild $out/bin/
      runHook postInstall
    '';
  };
in

pkgs.go_1_27.overrideAttrs (
  _finalAttrs: previousAttrs: {
    pname = "go-wasm-linux";
    version = "1.28rc1-port-7e44fe847e";
    inherit src;
    # Go 1.28 needs a Go 1.26 or newer bootstrap toolchain.
    env = previousAttrs.env // {
      GOROOT_BOOTSTRAP = "${pkgs.go_1_27}/share/go";
    };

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

    # nixpkgs' native Go tests use its own package scope; these run the
    # compiler's output in a Lowland guest.
    passthru = previousAttrs.passthru // {
      tests.integration = vm-test.installedTest {
        name = "go-integration";
        cpus = 2;
        init = "${integration}/bin/go-integration.test";
        contents = [
          busybox
          integration
        ];
        files = {
          "/child" = "${integration}/bin/child";
          "/grandchild" = "${integration}/bin/grandchild";
        };
      };
    };
    meta = previousAttrs.meta // {
      badPlatforms = [ lib.systems.inspect.patterns.isWasm ];
    };
  }
)
