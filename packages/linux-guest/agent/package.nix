{
  bytes,
  lib,
  stdenv,
  pkgs,
  kernel,
}:

let
  # Only what the compiler reads, so documentation and the boot disk's init
  # script can change without rebuilding the agent.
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
      mkdir -p node_modules/@lowland/bytes node_modules/@lowland/kernel
      cp ${../src/abi.ts} abi.ts
      cp -r ${bytes}/. node_modules/@lowland/bytes/
      cp -r ${kernel}/. node_modules/@lowland/kernel/
      echo '{"type":"module","dependencies":{"@lowland/bytes":"*","@lowland/kernel":"*"}}' > package.json
      node gen-abi-check.ts ./abi.ts > abi-check.c
      $CC -Wall -Wextra -Werror -Wno-error=unused-command-line-argument \
        -c abi-check.c -o abi-check.o
      runHook postBuild
    '';

    installPhase = "touch $out";
  };
in
package
// {
  tests.abi = abi;
}
