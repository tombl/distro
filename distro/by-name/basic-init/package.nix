{
  lib,
  pkgs,
  stdenv,
  vm-test,
  libcxx,
  musl-loader,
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
      # Raises the program's declared memory maximum above the
      # compiler's default.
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

  namedSemaphoreCheck = installedCheck {
    name = "named-semaphore";
    heavy = true;
    cpus = 2;
  };

  # A program with a library that it is linked with, and one that it opens.
  dlopenProgram = stdenv.mkDerivation {
    name = "basic-init-dlopen";
    inherit src;
    buildPhase = ''
      runHook preBuild
      cd tests/dlopen
      $CC -fPIC -shared -Wl,-soname,libone.so -o libone.so one.c
      $CC -fPIC -shared -o libtwo.so two.c
      $CC -fPIC -pie -Wl,--fatal-warnings,--max-memory=536870912 -o init main.c libone.so
      runHook postBuild
    '';
    installPhase = ''
      runHook preInstall
      install -D init $out/bin/init
      install -D -t $out/lib libone.so libtwo.so
      runHook postInstall
    '';
  };

  # A C++ program and library that throw exceptions at each other. This and dlopen
  # become Node tests once musl-loader and libcxx are recipes.
  dlopenCxxProgram = stdenv.mkDerivation {
    name = "basic-init-dlopen-cxx";
    inherit src;
    buildPhase = ''
      runHook preBuild
      cd tests/dlopen-cxx
      $CXX -fPIC -shared -o libplugin.so library.cpp
      $CXX -fPIC -pie -rdynamic -Wl,--fatal-warnings -o init main.cpp
      runHook postBuild
    '';
    installPhase = ''
      runHook preInstall
      install -D init $out/bin/init
      install -D -t $out/lib libplugin.so
      runHook postInstall
    '';
  };

  # Modules that no compiler emits.
  watModules = pkgs.runCommand "wat-modules" { nativeBuildInputs = [ pkgs.wasm-tools ]; } ''
    mkdir -p $out/bin
    for wat in ${src}/tests/*.wat; do
      wasm-tools parse $wat -o $out/bin/$(basename $wat .wat)
    done
    chmod 0755 $out/bin/*
  '';

  vforkExecCheck =
    name: cpus:
    installedCheck {
      inherit name cpus;
      source = "tests/vfork-exec.c";
      contents = [ watModules ];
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
      remoteMemoryDisk
      schedulerHandoffDisk
      ;
    tests = {
      auxv = installedCheck { name = "auxv"; };
      boot = installedCheck { name = "boot"; };
      brk = installedCheck { name = "brk"; };
      cancel-blocked = installedCheck {
        name = "cancel-blocked";
        cpus = 2;
      };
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
      clone3-unsupported = installedCheck { name = "clone3-unsupported"; };
      credentials = installedCheck { name = "credentials"; };
      cwd = installedCheck { name = "cwd"; };
      cxx-exceptions = installedCheck {
        name = "cxx-exceptions";
        source = "tests/cxx-exceptions.cpp";
      };
      dlopen = vm-test.installedTest {
        name = "basic-init-dlopen";
        init = "${dlopenProgram}/bin/init";
        contents = [
          dlopenProgram
          musl-loader
        ];
      };
      dlopen-cxx = vm-test.installedTest {
        name = "basic-init-dlopen-cxx";
        init = "${dlopenCxxProgram}/bin/init";
        contents = [
          dlopenCxxProgram
          libcxx
          musl-loader
        ];
      };
      eventfd-unix = installedCheck { name = "eventfd-unix"; };
      epoll = installedCheck { name = "epoll"; };
      exec-args = installedCheck { name = "exec-args"; };
      exec-cache = installedCheck {
        name = "exec-cache";
        cpus = 2;
      };
      exec-refused = installedCheck {
        name = "exec-refused";
        contents = [ watModules ];
      };
      futex = installedCheck { name = "futex"; };
      futex-mm = installedCheck { name = "futex-mm"; };
      initcpio = initcpioCheck;
      kernel-memory-growth = kernelMemoryGrowthCheck;
      large-executable = installedCheck { name = "large-executable"; };
      malloc = installedCheck { name = "malloc"; };
      malloc-failure = installedCheck { name = "malloc-failure"; };
      malloc-thread = installedCheck { name = "malloc-thread"; };
      memfd = installedCheck { name = "memfd"; };
      named-semaphore = namedSemaphoreCheck;
      proc-busy-args = installedCheck {
        name = "proc-busy-args";
        # One CPU computes while the test reads /proc on the other.
        cpus = 2;
      };
      proc-self-mem = installedCheck { name = "proc-self-mem"; };
      posix-spawn-stress = posixSpawnStressCheck;
      ptrace = installedCheck { name = "ptrace"; };
      pty = installedCheck { name = "pty"; };
      ramfs-fallocate = installedCheck { name = "ramfs-fallocate"; };
      ramfs-truncate = installedCheck { name = "ramfs-truncate"; };
      realloc-large = installedCheck {
        name = "realloc-large";
        cpus = 2;
      };
      remote-memory = remoteMemoryCheck;
      scheduler-handoff = schedulerHandoffCheck;
      setjmp = setjmpCheck;
      signal-syscall-return = signalSyscallReturnCheck "plain" "";
      signal-syscall-return-sjlj = signalSyscallReturnCheck "sjlj" "-DUSE_SJLJ";
      signal-correctness = installedCheck { name = "signal-correctness"; };
      signal-exec = installedCheck { name = "signal-exec"; };
      signal-handler-escape = installedCheck { name = "signal-handler-escape"; };
      signal-handler-prototype = installedCheck { name = "signal-handler-prototype"; };
      signal-temporary-mask = installedCheck { name = "signal-temporary-mask"; };
      sigsetjmp = sigsetjmpCheck;
      sigsetjmp-handler = sigsetjmpHandlerCheck;
      spawn-stop = installedCheck {
        name = "spawn-stop";
        cpus = 2;
      };
      stdint-limits = installedCheck { name = "stdint-limits"; };
      stdio-unbuffered-proc = installedCheck { name = "stdio-unbuffered-proc"; };
      pthread-getattr-main = installedCheck { name = "pthread-getattr-main"; };
      pthread-no-tls = installedCheck { name = "pthread-no-tls"; };
      thread-local = installedCheck { name = "thread-local"; };
      thread-local-destructors = installedCheck {
        name = "thread-local-destructors";
        source = "tests/thread-local-destructors.cpp";
      };
      threads = installedCheck { name = "threads"; };
      thread-trap = installedCheck {
        name = "thread-trap";
        # Optimized, so that its recursion leaves the stack in linear memory alone.
        extraFlags = "-O2";
      };
      syscall-64bit-args = installedCheck {
        name = "syscall-64bit-args";
        # The test grows its memory past 2 GiB for pointers with the sign bit set.
        maxMemory = 3 * 1024 * 1024 * 1024;
      };
      syscall-latency = installedCheck { name = "syscall-latency"; };
      timer = installedCheck { name = "timer"; };
      tmap = installedCheck {
        name = "tmap";
        # A thread that computes needs a cpu of its own.
        cpus = 3;
        contents = [ watModules ];
      };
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
      user-value-atomic = installedCheck {
        name = "user-value-atomic";
        cpus = 2;
      };
      vfork-exec = vforkExecCheck "vfork-exec" 1;
      vfork-exec-smp = vforkExecCheck "vfork-exec-smp" 2;
      vsock = installedCheck { name = "vsock"; };
      wallclock = installedCheck { name = "wallclock"; };
    };
  };
})
