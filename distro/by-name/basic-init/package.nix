{
  lib,
  pkgs,
  stdenv,
  vm-test,
}:

let
  # Only what the compiler reads, so editing this recipe or a test script
  # does not rebuild every test program.
  src = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions [
      ./init.c
      ./tests
    ];
  };

  buildInitWith =
    name: source: extraFlags:
    stdenv.mkDerivation {
      pname = name;
      version = "0.0.0";
      inherit src;

      buildPhase = ''
        runHook preBuild
        ${
          if pkgs.lib.hasSuffix ".cpp" source then "$CXX" else "$CC"
        } ${extraFlags} -Wl,--fatal-warnings -o init ${source}
        runHook postBuild
      '';

      installPhase = ''
        runHook preInstall
        mkdir -p $out/bin
        cp init $out/bin/init
        runHook postInstall
      '';
    };

  buildInit = name: source: buildInitWith name source "";

  installedCheck =
    {
      name,
      source ? "tests/${name}.c",
      extraFlags ? "",
      # Raises the program's declared memory maximum above the platform's
      # defaultMaxMemory.
      maxMemory ? null,
      contents ? [ ],
      cpus ? 1,
      heavy ? true,
    }:
    let
      package = buildInitWith "basic-init-${name}" source extraFlags;
      initPackage = if maxMemory == null then package else package.overrideAttrs { inherit maxMemory; };
    in
    vm-test.installedTest {
      name = "basic-init-${name}";
      init = "${initPackage}/bin/init";
      contents = [ initPackage ] ++ contents;
      inherit cpus heavy;
    };

  schedulerHandoffPackage = buildInit "basic-init-scheduler-handoff" "tests/scheduler-handoff.c";
  schedulerHandoffDisk = vm-test.testDisk {
    name = "basic-init-scheduler-handoff";
    init = "${schedulerHandoffPackage}/bin/init";
    contents = [ schedulerHandoffPackage ];
  };

  schedulerHandoffCheck = installedCheck {
    name = "scheduler-handoff";
    cpus = 2;
  };

  remoteMemoryPackage = buildInit "basic-init-remote-memory" "tests/remote-memory.c";
  remoteMemoryDisk = vm-test.testDisk {
    name = "basic-init-remote-memory";
    init = "${remoteMemoryPackage}/bin/init";
    contents = [ remoteMemoryPackage ];
  };

  remoteMemoryCheck = installedCheck {
    name = "remote-memory";
    cpus = 2;
  };

  remoteMemoryBusyPackage =
    buildInitWith "basic-init-remote-memory-busy" "tests/remote-memory-busy.c"
      "-O1";
  remoteMemoryBusyDisk = vm-test.testDisk {
    name = "basic-init-remote-memory-busy";
    init = "${remoteMemoryBusyPackage}/bin/init";
    contents = [ remoteMemoryBusyPackage ];
  };

  posixSpawnStressPackage = buildInit "basic-init-posix-spawn-stress" "tests/posix-spawn-stress.c";
  posixSpawnStressDisk = vm-test.testDisk {
    name = "basic-init-posix-spawn-stress";
    init = "${posixSpawnStressPackage}/bin/init";
    contents = [ posixSpawnStressPackage ];
  };

  growWhileThreadsEndPackage = buildInit "basic-init-grow-while-threads-end" "tests/grow-while-threads-end.c";
  growWhileThreadsEndDisk = vm-test.testDisk {
    name = "basic-init-grow-while-threads-end";
    init = "${growWhileThreadsEndPackage}/bin/init";
    contents = [ growWhileThreadsEndPackage ];
  };

  posixSpawnStressCheck = installedCheck {
    name = "posix-spawn-stress";
    heavy = true;
  };

  # Optimized, so that its recursion leaves the stack in linear memory alone.
  threadTrapPackage = buildInitWith "basic-init-thread-trap" "tests/thread-trap.c" "-O2";
  threadTrapDisk = vm-test.testDisk {
    name = "basic-init-thread-trap";
    init = "${threadTrapPackage}/bin/init";
    contents = [ threadTrapPackage ];
  };

  threadTrapCheck = installedCheck {
    name = "thread-trap";
    extraFlags = "-O2";
  };

  namedSemaphoreCheck = installedCheck {
    name = "named-semaphore";
    heavy = true;
    cpus = 2;
  };

  moduleDefinedMemory =
    pkgs.runCommand "module-defined-memory.wasm"
      {
        nativeBuildInputs = [ pkgs.wabt ];
      }
      ''
        mkdir -p $out/bin
        wat2wasm ${./tests/module-defined-memory.wat} -o $out/bin/module-defined-memory
        chmod 0755 $out/bin/module-defined-memory
      '';

  memoryAbiCheck = installedCheck {
    name = "memory-abi";
    contents = [ moduleDefinedMemory ];
  };

  vforkExecModules =
    pkgs.runCommand "vfork-exec-modules"
      {
        nativeBuildInputs = [ pkgs.wabt ];
      }
      ''
        mkdir -p $out/bin
        wat2wasm --enable-threads ${./tests/data-past-memory.wat} -o $out/bin/data-past-memory
        wat2wasm --enable-threads ${./tests/start-syscall.wat} -o $out/bin/start-syscall
        wat2wasm --enable-threads ${./tests/start-trap.wat} -o $out/bin/start-trap
        wat2wasm --enable-threads ${./tests/start-trap-large.wat} -o $out/bin/start-trap-large
        chmod 0755 $out/bin/*
      '';

  # A file with a user xattr, in an EROFS image the guest mounts from a file.
  # The xattr comes from a pax header, since the build sandbox's filesystem
  # need not support user xattrs.
  erofsImage =
    pkgs.runCommand "basic-init-erofs-image"
      {
        nativeBuildInputs = [
          pkgs.buildPackages.erofs-utils
          pkgs.buildPackages.python3
        ];
      }
      ''
        python3 - <<'PY'
        import io, tarfile
        data = b"hello from erofs\n"
        info = tarfile.TarInfo("hello")
        info.size = len(data)
        info.mode = 0o644
        info.pax_headers = {"SCHILY.xattr.user.origin": "basic-init"}
        with tarfile.open("image.tar", "w", format=tarfile.PAX_FORMAT) as tar:
            tar.addfile(info, io.BytesIO(data))
        PY
        mkdir -p $out/share/basic-init
        mkfs.erofs --tar=f $out/share/basic-init/image.erofs image.tar
      '';

  vforkExecCheck =
    name: cpus:
    installedCheck {
      inherit name cpus;
      source = "tests/vfork-exec.c";
      contents = [ vforkExecModules ];
    };

  initcpioPayload = pkgs.runCommand "basic-init-initcpio-payload" { } ''
    mkdir -p $out
    dd if=/dev/zero of=$out/payload bs=1M count=3 status=none
    printf 'start-of-payload' | dd of=$out/payload bs=1 seek=0 conv=notrunc status=none
    printf 'middle-of-payload' | dd of=$out/payload bs=1 seek=1572864 conv=notrunc status=none
    printf 'end-of-payload' | dd of=$out/payload bs=1 seek=3145712 conv=notrunc status=none
  '';

  initcpioCheck = installedCheck {
    name = "initcpio";
    contents = [ initcpioPayload ];
  };

  # This exercises musl's __wasm_setjmp/__wasm_longjmp helpers and proves the
  # platform compiler flags lower ordinary consumer call sites.
  setjmpCheck = installedCheck { name = "setjmp"; };

  sigsetjmpCheck = installedCheck { name = "sigsetjmp"; };

  sigsetjmpHandlerCheck = installedCheck { name = "sigsetjmp-handler"; };

  signalSyscallReturnCheck =
    name: extraFlags:
    installedCheck {
      name = "signal-syscall-return-${name}";
      source = "tests/signal-syscall-return.c";
      inherit extraFlags;
    };

  kernelMemoryGrowthCheck = installedCheck {
    name = "kernel-memory-growth";
    cpus = 2;
  };
in
(buildInitWith "basic-init" "init.c" "").overrideAttrs (old: {
  passthru = (old.passthru or { }) // {
    inherit
      growWhileThreadsEndDisk
      posixSpawnStressDisk
      remoteMemoryBusyDisk
      remoteMemoryDisk
      schedulerHandoffDisk
      threadTrapDisk
      ;
    tests = {
      auxv = installedCheck { name = "auxv"; };
      boot = installedCheck { name = "boot"; };
      brk = installedCheck { name = "brk"; };
      cancellation = installedCheck { name = "cancellation"; };
      c-cleanup = installedCheck {
        name = "c-cleanup";
        extraFlags = "-fexceptions";
      };
      clone = installedCheck { name = "clone"; };
      clone-fd = installedCheck { name = "clone-fd"; };
      clone-job-control = installedCheck { name = "clone-job-control"; };
      clone-latency = installedCheck { name = "clone-latency"; };
      clone-multithreaded-no-vm = installedCheck { name = "clone-multithreaded-no-vm"; };
      clone-memory-limit = installedCheck { name = "clone-memory-limit"; };
      clone-nested = installedCheck { name = "clone-nested"; };
      clone-proc-reader = installedCheck {
        name = "clone-proc-reader";
        # The reader's remote copy completes on the other CPU while this
        # process enters clone().
        cpus = 2;
      };
      clone-no-vm = installedCheck { name = "clone-no-vm"; };
      clone-return = installedCheck { name = "clone-return"; };
      clone-signal-handler = installedCheck { name = "clone-signal-handler"; };
      clone-signals = installedCheck { name = "clone-signals"; };
      clone-tid = installedCheck { name = "clone-tid"; };
      clone-tls = installedCheck { name = "clone-tls"; };
      credentials = installedCheck { name = "credentials"; };
      cwd = installedCheck { name = "cwd"; };
      cxx-exceptions = installedCheck {
        name = "cxx-exceptions";
        source = "tests/cxx-exceptions.cpp";
      };
      eventfd-unix = installedCheck { name = "eventfd-unix"; };
      epoll = installedCheck { name = "epoll"; };
      exec-args = installedCheck { name = "exec-args"; };
      futex = installedCheck { name = "futex"; };
      futex-mm = installedCheck { name = "futex-mm"; };
      initcpio = initcpioCheck;
      kernel-memory-growth = kernelMemoryGrowthCheck;
      large-executable = installedCheck { name = "large-executable"; };
      malloc = installedCheck { name = "malloc"; };
      malloc-failure = installedCheck { name = "malloc-failure"; };
      malloc-thread = installedCheck { name = "malloc-thread"; };
      memory-abi = memoryAbiCheck;
      named-semaphore = namedSemaphoreCheck;
      proc-self-mem = installedCheck { name = "proc-self-mem"; };
      posix-spawn-stress = posixSpawnStressCheck;
      ptrace = installedCheck { name = "ptrace"; };
      pty = installedCheck { name = "pty"; };
      overlay-rename = installedCheck { name = "overlay-rename"; };
      ramfs-fallocate = installedCheck { name = "ramfs-fallocate"; };
      ramfs-rename = installedCheck { name = "ramfs-rename"; };
      ramfs-truncate = installedCheck { name = "ramfs-truncate"; };
      remote-memory = remoteMemoryCheck;
      remote-memory-busy = installedCheck {
        name = "remote-memory-busy";
        extraFlags = "-O1";
        # The target never gives up its cpu.
        cpus = 2;
      };
      scheduler-handoff = schedulerHandoffCheck;
      setjmp = setjmpCheck;
      signal-syscall-return = signalSyscallReturnCheck "plain" "";
      signal-syscall-return-sjlj = signalSyscallReturnCheck "sjlj" "-DUSE_SJLJ";
      signal-correctness = installedCheck { name = "signal-correctness"; };
      signal-exec = installedCheck { name = "signal-exec"; };
      signal-handler-escape = installedCheck { name = "signal-handler-escape"; };
      signal-temporary-mask = installedCheck { name = "signal-temporary-mask"; };
      sigsetjmp = sigsetjmpCheck;
      sigsetjmp-handler = sigsetjmpHandlerCheck;
      stdint-limits = installedCheck { name = "stdint-limits"; };
      stdio-unbuffered-proc = installedCheck { name = "stdio-unbuffered-proc"; };
      pthread-getattr-main = installedCheck { name = "pthread-getattr-main"; };
      pthread-no-tls = installedCheck { name = "pthread-no-tls"; };
      thread-local = installedCheck { name = "thread-local"; };
      threads = installedCheck { name = "threads"; };
      thread-trap = threadTrapCheck;
      syscall-64bit-args = installedCheck {
        name = "syscall-64bit-args";
        # The test grows its memory past 2 GiB for pointers with the sign bit set.
        maxMemory = 3 * 1024 * 1024 * 1024;
      };
      syscall-latency = installedCheck { name = "syscall-latency"; };
      timer = installedCheck { name = "timer"; };
      tls = installedCheck { name = "tls"; };
      uapi-ptrace = installedCheck { name = "uapi-ptrace"; };
      user-copy-partial = installedCheck {
        name = "user-copy-partial";
        # The writer may spin in the kernel; the parent needs its own CPU to
        # time it out.
        cpus = 2;
      };
      user-memory-growth = installedCheck { name = "user-memory-growth"; };
      user-memory-rlimit = installedCheck { name = "user-memory-rlimit"; };
      executor-config = installedCheck {
        name = "executor-config";
        contents = [ erofsImage ];
      };
      copy-exec = installedCheck {
        name = "copy-exec";
        contents = [ vforkExecModules ];
      };
      vfork-exec = vforkExecCheck "vfork-exec" 1;
      vfork-exec-smp = vforkExecCheck "vfork-exec-smp" 2;
      vsock = installedCheck { name = "vsock"; };
      wallclock = installedCheck { name = "wallclock"; };
    };
  };
})
