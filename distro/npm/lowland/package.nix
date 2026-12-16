{
  apk-tools-host,
  assets,
  busybox,
  canonicalExt4,
  jq,
  lib,
  mkApk,
  node-workspace,
  pkgs,
}:

let
  inherit ((builtins.fromJSON (builtins.readFile ../../../packages/lowland/package.json))) version;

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

  # The machine layer alone, compiled without Node's types.
  # vm-test boots kernels through it, so those checks rerun only when the
  # machine or the kernel changes, not the rest of the package.
  machine = workspaceBuild {
    pname = "lowland-machine";
    paths = [
      "packages/lowland/tsconfig.json"
      "packages/lowland/scripts/bundle-worker.ts"
      "packages/lowland/src/bytes"
      "packages/lowland/src/machine"
    ];
    buildPhase = ''
      runHook preBuild

      cd packages/lowland
      echo '{ "extends": "./tsconfig.json", "compilerOptions": { "types": [] }, "include": ["src/machine/**/*.ts"] }' \
        >tsconfig.machine.json
      pnpm exec tsc -p tsconfig.machine.json
      node scripts/bundle-worker.ts

      runHook postBuild
    '';
    installPhase = ''
      runHook preInstall

      mkdir -p $out/assets
      cp -r dist $out/dist
      echo '{ "type": "module" }' >$out/package.json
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

    passthru.checks = checks;
  };

  # The tests' type check and the unit tests that boot nothing.
  unit = workspaceBuild {
    pname = "lowland-unit-test";
    nativeBuildInputs = [ pkgs.wasm-tools ];
    paths = [
      "packages/lowland/src"
      "packages/lowland/test"
      "packages/lowland/tsconfig.json"
      "scripts/test-assets.ts"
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

  # Local packages keep both the CLI and image suites offline.
  imageFixtures = {
    "busybox.apk" = "${busyboxPackage}/${busyboxPackage.filename}";
    "jq.apk" = "${jqPackage}/${jqPackage.filename}";
    "resolver.apk" = "${resolverPackage}/${resolverPackage.filename}";
    "canonical.ext4" = canonicalExt4;
    "rootfs.squashfs" =
      pkgs.runCommand "busybox.squashfs" { nativeBuildInputs = [ pkgs.squashfsTools ]; }
        ''
          mksquashfs ${busybox} "$out" -noappend -no-progress -all-root -processors 1 -comp gzip
        '';
    "unsigned-repository" = unsignedRepository;
  };

  checks = {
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
            echo hello >motd
            lowland build \
              -p ${imageFixtures."busybox.apk"} \
              -f motd:/etc/motd:0644 \
              -l /usr/bin/hi=/bin/busybox \
              -o image.erofs
            magic=$(od -An -tx4 -j1024 -N4 image.erofs | tr -d ' ')
            if [[ $magic != e0f5e1e2 ]]; then
              echo "lowland build wrote no EROFS image (magic $magic)" >&2
              exit 1
            fi
            lowland build -f ${jq}/bin/jq:/bin/jq -o standalone.erofs
            result=$(lowland run --image standalone.erofs jq -n '6 * 7')
            test "$result" = 42
            mkdir $out
          '';
    };
  };
in
{
  inherit
    dist
    machine
    package
    imageFixtures
    ;
}
