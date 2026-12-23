# The guest half of the protocol, and the initramfs that boots it as PID 1.
{
  lib,
  stdenv,
  pkgs,
}:

let
  source = ../packages/lowland;

  # Only what the compiler reads, so documentation and the boot disk's init
  # script can change without rebuilding the agent.
  src = lib.fileset.toSource {
    root = source + "/agent";
    fileset = lib.fileset.unions [
      (source + "/agent/agent.c")
      (source + "/agent/gen-abi-check.ts")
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
      # abi.ts imports the bytes helpers and SystemError beside it in the
      # package source.
      mkdir -p src/guest src/bytes src/internal
      cp ${source + "/src/guest/abi.ts"} src/guest/abi.ts
      cp ${source + "/src/bytes/index.ts"} src/bytes/index.ts
      cp ${source + "/src/internal/error.ts"} src/internal/error.ts
      echo '{"type":"module"}' > package.json
      node gen-abi-check.ts ./src/guest/abi.ts > abi-check.c
      $CC -Wall -Wextra -Werror -Wno-error=unused-command-line-argument \
        -c abi-check.c -o abi-check.o
      runHook postBuild
    '';

    installPhase = "touch $out";
  };

  # An uncompressed newc archive holding only /init. The kernel unpacks it over
  # its built-in archive and runs it as PID 1, so the agent needs no disk of
  # its own. Everything else comes from the host's mounts.
  initramfs = pkgs.runCommand "linux-guest-agent.cpio" { nativeBuildInputs = [ pkgs.cpio ]; } ''
    mkdir root
    install -m 0755 ${package}/bin/linux-guest-agent root/init
    touch -d @1 root/init
    (cd root && printf 'init\0' | cpio --null --reproducible --owner=0:0 -H newc -o --quiet) > $out
    # The archive holds exactly /init, which is what the kernel runs.
    [ "$(cpio -it --quiet < $out)" = init ]
  '';
in
package
// {
  inherit initramfs;
  tests.abi = abi;
}
