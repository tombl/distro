# CUTOVER: goes when the kernel, the guest agent and their tests build from recipes.
{
  lib,
  stdenv,
  pkgs,
}:

let
  # Only what the compiler reads, so documentation can change without
  # rebuilding the agent.
  src = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions [
      ./agent.c
      ./gen-abi-check.ts
    ];
  };

  package = stdenv.mkDerivation {
    pname = "linux-guest-agent";
    version = "0.0.0";
    inherit src;

    buildPhase = ''
      runHook preBuild
      $CC -Wall -Wextra -Werror -Wno-error=unused-command-line-argument \
        -Wl,--fatal-warnings -o linux-guest-agent agent.c
      runHook postBuild
    '';

    installPhase = ''
      runHook preInstall
      mkdir -p $out/bin
      cp linux-guest-agent $out/bin/linux-guest-agent
      runHook postInstall
    '';
  };

  # The host library's abi.ts is the single source of truth for guest ABI
  # facts (syscall numbers, struct layouts). This check compiles — never
  # runs — a generated file of _Static_asserts with the guest toolchain, so
  # any drift between abi.ts and the real headers is a build failure.
  abi = stdenv.mkDerivation {
    pname = "linux-guest-agent-abi-check";
    version = "0.0.0";
    inherit src;
    nativeBuildInputs = [ pkgs.nodejs_26 ];

    buildPhase = ''
      runHook preBuild
      install -D ${../src/guest/abi.ts} src/guest/abi.ts
      install -D ${../src/bytes/index.ts} src/bytes/index.ts
      echo '{"type":"module"}' > package.json
      node gen-abi-check.ts ./src/guest/abi.ts > abi-check.c
      $CC -Wall -Wextra -Werror -Wno-error=unused-command-line-argument \
        -c abi-check.c -o abi-check.o
      runHook postBuild
    '';

    installPhase = "touch $out";
  };

  # An archive that holds only /init. The kernel unpacks it over its built-in
  # one and runs the agent as PID 1.
  initramfs = pkgs.runCommand "linux-guest-agent.cpio" { nativeBuildInputs = [ pkgs.cpio ]; } ''
    install -m 0755 ${package}/bin/linux-guest-agent init
    touch -d @1 init
    printf 'init\0' | cpio --null --reproducible --owner=0:0 -H newc -o --quiet > $out
  '';
in
package
// {
  inherit initramfs;
  tests.abi = abi;
}
