{
  apk-tools-host,
  build-seed,
  busybox,
  callPackage,
  jq,
  lib,
  linux,
  mkApk,
  node-workspace,
  pkgs,
  test-assets,
}:

let
  # The guest half of the protocol, built for the guest, and the initramfs
  # that boots it as PID 1.
  agent = callPackage ./agent/package.nix { };
  agentInitramfs = callPackage ./agent.nix { inherit agent; };
  # The canonical system image that lowland/image attaches.
  rootfs = callPackage ./rootfs.nix { };
  builderImage = callPackage ./builder.nix { };
  # A writable copy of the canonical system for the image tests.
  canonicalExt4 = callPackage ./rootfs.nix {
    format = "ext4";
    size = "64M";
  };

  # The files the package loads relative to its modules, from assets/, by
  # role. Each name must match the `new URL("../../assets/…")` that loads it
  # in packages/lowland/src, and nothing else names them.
  assets = {
    kernel = {
      name = "vmlinux.wasm";
      path = "${linux}/vmlinux.wasm";
    };
    agent = {
      name = "agent.cpio";
      path = agentInitramfs;
    };
    rootfs = {
      name = "rootfs.erofs";
      path = rootfs;
    };
    builder = {
      name = "builder.erofs";
      path = builderImage;
    };
  };

  inherit ((builtins.fromJSON (builtins.readFile ./package.json))) version;

  # Every step runs pnpm in the workspace the source paths give.
  workspaceBuild =
    {
      pname,
      paths,
      buildPhase,
      installPhase,
      nativeBuildInputs ? [ ],
      passthru ? { },
    }:
    pkgs.stdenvNoCC.mkDerivation {
      inherit
        pname
        version
        buildPhase
        installPhase
        passthru
        ;
      src = node-workspace.source ([ "tsconfig.base.json" ] ++ paths);
      env.CI = "true";
      pnpmDeps = node-workspace.deps;
      nativeBuildInputs = [
        pkgs.nodejs_26
        pkgs.pnpmConfigHook
        node-workspace.pnpm
      ]
      ++ nativeBuildInputs;
    };

  # The machine and its devices alone, compiled without Node's types and unit-tested.
  # vm-test boots kernels through it, so those checks rerun only when the
  # machine or the kernel changes, not the rest of the package.
  machine = workspaceBuild {
    pname = "lowland-machine";
    nativeBuildInputs = [ pkgs.wasm-tools ];
    paths = [
      "packages/lowland/package.json"
      "packages/lowland/tsconfig.json"
      "packages/lowland/scripts/bundle-worker.ts"
      "packages/lowland/src/bytes"
      "packages/lowland/src/devices"
      "packages/lowland/src/internal"
      "packages/lowland/src/machine"
      "packages/lowland/src/virtio"
      "packages/lowland/test/machine"
      "packages/lowland/src/network/ethernet.ts"
    ];
    buildPhase = ''
      runHook preBuild

      cd packages/lowland
      echo '{ "extends": "./tsconfig.json", "compilerOptions": { "types": [] }, "include": ["src/machine/**/*.ts", "src/devices/**/*.ts"] }' \
        >tsconfig.machine.json
      pnpm exec tsc -p tsconfig.machine.json
      node scripts/bundle-worker.ts
      pnpm run test:machine

      runHook postBuild
    '';
    installPhase = ''
      runHook preInstall

      mkdir -p $out/assets
      cp -r dist $out/dist
      # Entry points outside this part fail to resolve.
      cp package.json $out/package.json
      cp ${assets.kernel.path} $out/assets/${assets.kernel.name}

      runHook postInstall
    '';
  };

  # The compiled package without its assets. Tests are left to the checks, so
  # a change to them rebuilds nothing that depends on the JavaScript.
  dist = workspaceBuild {
    pname = "lowland-dist";
    paths = [
      "packages/lowland/scripts/bundle-worker.ts"
      "packages/lowland/scripts/copy-patches.ts"
      "packages/lowland/src"
      "packages/lowland/tsconfig.json"
      "packages/lowland/tsconfig.web.json"
    ];
    buildPhase = ''
      runHook preBuild

      cd packages/lowland
      pnpm exec tsc --noEmit
      pnpm exec tsc -p tsconfig.web.json
      pnpm run build

      runHook postBuild
    '';
    installPhase = ''
      runHook preInstall

      mkdir -p $out
      cp -r dist $out/dist

      runHook postInstall
    '';
  };

  # The workspace with the compiled package and every asset in place.
  materialize = node-workspace.installBuilt {
    lowland = dist;
    assets = lib.attrValues assets;
  };

  package = pkgs.stdenvNoCC.mkDerivation {
    pname = "lowland";
    inherit version;
    src = node-workspace.source [
      "packages/lowland/LICENSE"
      "packages/lowland/README.md"
      "scripts/pack-package.ts"
      "scripts/packages.ts"
    ];
    nativeBuildInputs = [ pkgs.nodejs_26 ];

    buildPhase = ''
      runHook preBuild

      export HOME=$TMPDIR
      ${materialize}

      runHook postBuild
    '';

    installPhase = ''
      runHook preInstall

      mkdir -p $out
      node scripts/pack-package.ts packages/lowland --out $out/package.tgz
      tar -xzf $out/package.tgz --strip-components=1 -C $out

      runHook postInstall
    '';

  };

  # The tests' type check and the unit tests that boot nothing. erofs-utils
  # lets the EROFS tests cross-check their images with mkfs.erofs and
  # fsck.erofs.
  unit = workspaceBuild {
    pname = "lowland-unit-test";
    nativeBuildInputs = [
      pkgs.erofs-utils
      pkgs.wasm-tools
    ];
    paths = [
      "packages/lowland/ci"
      "packages/lowland/src"
      "packages/lowland/test"
      "packages/lowland/tsconfig.json"
    ];
    buildPhase = ''
      runHook preBuild

      cd packages/lowland
      pnpm exec tsc -p test
      pnpm run test:unit

      runHook postBuild
    '';
    installPhase = "touch $out";
  };

  # A package that installs its own /etc/resolv.conf, which the build
  # helper's default link has to replace.
  resolver = pkgs.runCommand "lowland-test-resolver-0" { } ''
    mkdir -p $out/etc
    echo "nameserver 203.0.113.53" >$out/etc/resolv.conf
  '';

  busyboxPackage = mkApk busybox;
  jqPackage = mkApk jq;
  resolverPackage = mkApk resolver;

  # A repository index that nothing signs, which the build helper must refuse
  # even when local packages are installed without signature checks.
  unsignedRepository =
    pkgs.runCommand "lowland-image-unsigned-repository"
      {
        nativeBuildInputs = [ apk-tools-host ];
      }
      ''
        mkdir -p $out/wasm32
        cp ${jqPackage}/${jqPackage.filename} $out/wasm32/${jqPackage.filename}
        apk --allow-untrusted mkndx --output $out/wasm32/Packages.adb $out/wasm32/*.apk
      '';

  # The directory layout test/image/assets.ts and test/assets.ts consume, via
  # LOWLAND_IMAGE_TEST_ASSETS and LOWLAND_TEST_ASSETS or by building this
  # attribute themselves. A local package keeps the build helper tests
  # hermetic in the network-less Nix sandbox.
  imageAssets = pkgs.linkFarm "lowland-image-test-assets" {
    "busybox.apk" = "${busyboxPackage}/${busyboxPackage.filename}";
    "jq.apk" = "${jqPackage}/${jqPackage.filename}";
    "resolver.apk" = "${resolverPackage}/${resolverPackage.filename}";
    "rootfs.ext4" = canonicalExt4;
    "rootfs.squashfs" =
      pkgs.runCommand "busybox.squashfs" { nativeBuildInputs = [ pkgs.squashfsTools ]; }
        ''
          mksquashfs ${busybox} "$out" -noappend -no-progress -all-root -processors 1 -comp gzip
        '';
    "unsigned-repository" = unsignedRepository;
  };

  tests = {
    inherit unit;

    # Bundles small applications against the packed package with Vite and
    # esbuild, and checks that each output contains the assets of what it
    # imports and no others (packages/bundle-check/check.ts). The table of
    # results and sizes is the output.
    bundle-assets = workspaceBuild {
      pname = "lowland-bundle-check";
      paths = [ "packages/bundle-check" ];
      buildPhase = ''
        runHook preBuild

        rm packages/bundle-check/node_modules/lowland
        ln -s ${package} packages/bundle-check/node_modules/lowland
        pnpm --filter=@lowland/bundle-check check
        if ! pnpm --silent --filter=@lowland/bundle-check test >bundles.md; then
          cat bundles.md
          exit 1
        fi
        cat bundles.md

        runHook postBuild
      '';
      installPhase = ''
        mkdir $out
        cp bundles.md $out/
      '';
    };

    # Supply the same pinned archives the recipes fetch, so each machine
    # test can run with the build engine offline. Each test file starts with an
    # empty store, so this leaves out packages that take long to build.
    pkgs.integration =
      let
        archive =
          pin:
          let
            source = lib.importJSON pin;
          in
          pkgs.fetchurl {
            inherit (source) url;
            hash = source.integrity;
          };
      in
      node-workspace.mkTest {
        name = "lowland-pkgs-integration-test";
        paths = [
          "packages/lowland/ci"
          "packages/lowland/src"
          "packages/lowland/test/pkgs/fixture.ts"
        ];
        built.assets = [
          assets.kernel
          assets.agent
        ];
        assets = test-assets.select [ ];
        env.LOWLAND_BUILD_INPUTS = lib.concatStringsSep ":" (
          map toString [
            build-seed
            (archive ./src/pkgs/ccache/source.json)
            (archive ./src/pkgs/make/source.json)
            (archive ./src/pkgs/patch/source.json)
            (archive ./src/pkgs/sqlite3/source.json)
            (archive ./src/pkgs/zlib/source.json)
          ]
        );
        command = ''
          timeout --kill-after=5 600 pnpm --filter=lowland exec \
            node --test --test-concurrency=2 "src/pkgs/{ccache,sqlite3,zlib}/tests/*.test.ts"
        '';
      };

    guest.integration = node-workspace.mkTest {
      name = "lowland-guest-integration-test";
      paths = [
        "packages/lowland/src/browser"
        "packages/lowland/src/build"
        "packages/lowland/src/bytes"
        "packages/lowland/src/devices"
        "packages/lowland/src/erofs"
        "packages/lowland/src/guest"
        "packages/lowland/src/internal"
        "packages/lowland/src/machine"
        "packages/lowland/src/network"
        "packages/lowland/src/node"
        "packages/lowland/src/virtio"
        "packages/lowland/test/guest"
      ];
      built.assets = [
        assets.kernel
        assets.agent
      ];
      assets = test-assets.select [
        "bash"
        "boot.cpio"
        "clone-released-memory"
        "cpu-time"
        "exec-creds"
        "getdents-inode"
        "lifecycle.erofs"
        "memory-zero"
        "network-test"
        "rootfs.erofs"
        "rootfs.ext4"
        "secureexec"
        "spawn-exit"
        "user-trap"
        "virtio-bench"
      ];
      # A test holds a file lease, which Node cannot take.
      nativeBuildInputs = [ pkgs.python3 ];
      command = ''
        timeout --kill-after=5 900 pnpm --filter=lowland test:guest
      '';
    };

    image = {
      assets = imageAssets;
      integration = node-workspace.mkTest {
        name = "lowland-image-integration-test";
        paths = [
          "packages/lowland/src/build"
          "packages/lowland/src/bytes"
          "packages/lowland/src/devices"
          "packages/lowland/src/erofs"
          "packages/lowland/src/guest"
          "packages/lowland/src/image"
          "packages/lowland/src/internal"
          "packages/lowland/src/machine"
          "packages/lowland/src/network"
          "packages/lowland/src/node"
          "packages/lowland/src/virtio"
          "packages/lowland/test/image"
        ];
        built.assets = lib.attrValues assets;
        assets = imageAssets;
        env.LOWLAND_IMAGE_TEST_ASSETS = imageAssets;
        command = ''
          timeout --kill-after=5 600 pnpm --filter=lowland test:image
        '';
      };
    };

    cli = {
      # Exercise both offline inputs through the published command line.
      smoke =
        pkgs.runCommand "lowland-smoke-test"
          {
            nativeBuildInputs = [ pkgs.nodejs_26 ];
            passthru.ci.heavy = true;
          }
          ''
            lowland() {
              timeout --kill-after=5 600 node ${package}/dist/cli/cli.js "$@"
            }
            mkdir node_modules
            ln -s ${package} node_modules/lowland
            cat >recipe.ts <<'TS'
            import { file } from "lowland/build";
            const greeting: string = "hello";
            export const motd = file(greeting);
            TS
            lowland build ./recipe.ts motd --offline --store ./cache -o motd
            test "$(cat motd)" = hello
            lowland image \
              -p ${imageAssets}/busybox.apk \
              -f motd:/etc/motd:0644 \
              -l /usr/bin/hi=/bin/busybox \
              -o image.erofs
            magic=$(od -An -tx4 -j1024 -N4 image.erofs | tr -d ' ')
            if [[ $magic != e0f5e1e2 ]]; then
              echo "lowland image wrote no EROFS image (magic $magic)" >&2
              exit 1
            fi
            lowland image -f ${jq}/bin/jq:/bin/jq -o standalone.erofs
            result=$(lowland run --image standalone.erofs jq -n '6 * 7')
            test "$result" = 42
            mkdir $out
          '';

      # Boots machines through lowland run and the Linux API: commands, exit
      # statuses, standard I/O, terminals, host directories, disks, and the
      # ephemeral root. Python drives lowland run on a host pseudoterminal.
      integration = node-workspace.mkTest {
        name = "lowland-integration-test";
        paths = [
          "packages/lowland/src"
          "packages/lowland/test"
        ];
        built.assets = lib.attrValues assets;
        assets = imageAssets;
        nativeBuildInputs = [ pkgs.python3 ];
        command = ''
          timeout --kill-after=5 900 pnpm --filter=lowland test:cli
        '';
      };
    };
  };
in
package
// {
  inherit
    agent
    agentInitramfs
    assets
    builderImage
    dist
    machine
    rootfs
    ;
  # Root images for the guest tests; see
  # distro/build-support/node/test-assets.nix.
  testImages = {
    rootfs = callPackage ./test-rootfs.nix { };
    ext4Root = callPackage ./test-rootfs.nix {
      format = "ext4";
      size = "64M";
    };
  };
  tests = tests // {
    agent = agent.tests;
  };
}
