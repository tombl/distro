# Build-platform test harness: boots the kernel under Node and decides by the
# test's exit status, which the guest's PID 1 (test-init.c) reports to the
# host before powering off. See docs/architecture.md, "Testing".
{
  busybox,
  pkgs,
  lib,
  machine,
  mkImage,
  stdenv,
}:

let
  # Installed tests boot through a tiny BusyBox initramfs that mounts the
  # first disk as the root. The cpio constructor exists only for it.
  mkInitramfs = import ./initramfs.nix { inherit lib pkgs; };
  bootInitramfs = import ./boot-initramfs.nix { inherit busybox mkInitramfs; };

  runnerBase = pkgs.runCommand "vm-test-runner" { } ''
    mkdir $out
    cp ${./protocol.js} $out/protocol.js
    cp ${./run-test.js} $out/run-test.js
  '';

  # PID 1 of every test machine: runs the test at /init and reports how it
  # exited.
  testInit = stdenv.mkDerivation {
    pname = "vm-test-init";
    version = "0.0.0";
    src = ./test-init.c;
    dontUnpack = true;
    buildPhase = ''
      runHook preBuild
      $CC -O2 -Wall -Werror -Wl,--fatal-warnings -o vm-test-init $src
      runHook postBuild
    '';
    installPhase = ''
      runHook preInstall
      install -Dm755 vm-test-init $out/bin/vm-test-init
      runHook postInstall
    '';
  };

  runner = runnerBase // {
    tests.protocol =
      pkgs.runCommand "vm-test-protocol-check"
        {
          nativeBuildInputs = [ pkgs.nodejs_26 ];
        }
        ''
          cp ${./protocol.js} protocol.js
          cp ${./protocol-test.js} protocol-test.js

          node --test protocol-test.js
          mkdir $out
        '';

    # Boots one machine per outcome and checks that run-test.js tells them
    # apart by its exit status (see EXIT_STATUS in protocol.js).
    tests.outcomes =
      let
        cases = {
          pass = {
            script = "exit 0";
            expect = 0;
          };
          exit-status = {
            script = "exit 3";
            expect = 1;
          };
          signal = {
            script = "kill -KILL $$";
            expect = 1;
          };
          panic = {
            script = "mount -t proc proc /proc && echo c >/proc/sysrq-trigger";
            expect = 2;
          };
          poweroff-without-status = {
            script = "poweroff -f";
            expect = 3;
          };
          timeout = {
            script = "sleep 1000";
            expect = 124;
          };
        };
        disk =
          name: case:
          testDisk {
            name = "vm-test-outcome-${name}";
            init = pkgs.writeText "vm-test-outcome-${name}" ''
              #!/bin/busybox sh
              ${case.script}
            '';
            contents = [ busybox ];
            format = "ext4";
          };
      in
      pkgs.runCommand "vm-test-outcomes-check"
        {
          nativeBuildInputs = [ pkgs.nodejs ];
          passthru.ci.heavy = true;
        }
        ''
          ${lib.concatStrings (
            lib.mapAttrsToList (name: case: ''
              cp ${disk name case} ${name}.img
              chmod u+w ${name}.img
              set +e
              node ${runnerBase}/run-test.js --timeout 20 \
                ${machine}/dist/machine/index.js ${bootInitramfs} ${name}.img >${name}.log 2>&1
              status=$?
              set -e
              tail -n 3 ${name}.log
              if [ "$status" -ne ${toString case.expect} ]; then
                cat ${name}.log
                echo "${name}: run-test.js exited $status, expected ${toString case.expect}" >&2
                exit 1
              fi
              echo "${name}: exit status $status as expected"
            '') cases
          )}
          mkdir $out
        '';
  };

  # Low-level boot runner. It is deliberately private: callers construct an
  # APK-installed root with installedTest/installedDisk instead of supplying
  # an ad-hoc userspace image.
  bootInstalledSystem =
    {
      name,
      initramfs,
      disk ? null,
      disks ? [ ],
      cpus ? 1,
      heavy ? false,
    }:
    let
      allDisks = lib.optional (disk != null) disk ++ disks;
      diskCopies = lib.imap0 (index: source: {
        inherit index source;
        name = "disk-${toString index}.img";
      }) allDisks;
    in
    pkgs.runCommand "vm-test-${name}"
      {
        nativeBuildInputs = [ pkgs.nodejs_26 ];
        passthru.ci.heavy = heavy;
      }
      ''
        ${lib.concatMapStringsSep "\n" (diskCopy: ''
          cp ${diskCopy.source} ${diskCopy.name}
          chmod u+w ${diskCopy.name}
        '') diskCopies}
        set +e
        # run-test.js times the test out itself (status 124); timeout(1) only
        # backstops a runner that cannot stop.
        timeout --signal=KILL 330 node ${runner}/run-test.js \
          --cpus ${toString cpus} \
          --timeout 300 \
          ${machine}/dist/machine/index.js \
          ${initramfs} \
          ${lib.concatMapStringsSep " " (diskCopy: diskCopy.name) diskCopies} \
          2>&1
        status=$?
        set -e
        # run-test.js explains its own statuses (see protocol.js); only
        # timeout(1)'s backstop needs a message here.
        if [ "$status" -eq 137 ]; then
          echo "vm test failed: the runner did not stop within 330 seconds" >&2
        fi
        [ "$status" -eq 0 ] || exit "$status"
        mkdir $out
      '';

  # An mkImage root whose /init is the test program. The setup helper lets
  # init scripts recreate /dev/fd, which devtmpfs does not provide.
  installedDisk =
    {
      name,
      init,
      contents ? [ ],
      files ? { },
      format ? "erofs",
      size ? "256M",
    }:
    let
      fixtureName = lib.replaceStrings [ "_" ] [ "-" ] name;
    in
    assert lib.assertMsg (contents != [ ]) "installedDisk requires at least one package";
    assert lib.assertMsg (!(files ? "/init")) "installedDisk files cannot define /init; use init";
    assert lib.assertMsg (
      !(files ? "/vm-test-setup-dev-fd")
    ) "installedDisk files cannot override /vm-test-setup-dev-fd";
    mkImage {
      name = "${fixtureName}-system";
      packages = contents;
      inherit format size;
      files = files // {
        "/init" = {
          source = init;
          mode = "0755";
        };
        "/vm-test-setup-dev-fd" = {
          source = ./setup-dev-fd.sh;
          mode = "0755";
        };
      };
    };

  # An installedDisk whose /init is the test. The boot initramfs starts
  # test-init (at /vm-test-init) as PID 1 instead, which runs /init as its
  # child and reports its exit status to the host. run-test.js and the browser
  # tests decide a test by that status.
  testDisk =
    {
      files ? { },
      ...
    }@args:
    assert lib.assertMsg (!(files ? "/vm-test-init")) "testDisk files cannot override /vm-test-init";
    installedDisk (
      args
      // {
        files = files // {
          "/vm-test-init" = {
            source = "${testInit}/bin/vm-test-init";
            mode = "0755";
          };
        };
      }
    );

  installedTest =
    {
      name,
      init,
      contents ? [ ],
      files ? { },
      cpus ? 1,
      # Every installed test boots a VM and needs an isolated CI runner. The
      # aggregate builder can otherwise start enough guests concurrently to
      # starve unrelated tests and produce misleading failures.
      heavy ? true,
      disks ? [ ],
      size ? "256M",
    }:
    let
      fixtureName = lib.replaceStrings [ "_" ] [ "-" ] name;
      rootDisk = testDisk {
        name = "${fixtureName}-test";
        inherit
          contents
          files
          init
          size
          ;
        # Package checks are disposable machines and commonly exercise writes
        # to /etc, /root, and /var. Keep production image policy separate from
        # this mutable test fixture.
        format = "ext4";
      };
    in
    bootInstalledSystem {
      inherit cpus heavy name;
      disks = [ rootDisk ] ++ disks;
      initramfs = bootInitramfs;
    };
in
{
  inherit
    bootInitramfs
    installedDisk
    installedTest
    runner
    testDisk
    testInit
    ;
  recurseForDerivations = true;
}
