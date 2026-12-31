# Versioned sources for Go modules on linux/wasm32. Go and the kernel and
# musl structures are all ILP32, so x/sys types are generated from the distro
# headers with cgo -godefs, as for the other 32-bit Linux ports.
{
  lib,
  pkgs,
  buildPackages,
  llvm-toolchain,
  sysroot,
}:

let
  releases = import ./releases.nix;

  # Prepare module zip contents so the upstream hash is exactly the one
  # that cmd/go verifies, including nested module and vendor exclusions.
  prepare =
    module: recipe: version: hash:
    let
      # Go escapes capitals in proxy URLs and on disk, but the module
      # name in go.mod, go.sum and inside the archive keeps its case.
      escaped = lib.replaceStrings lib.upperChars (map (c: "!${lib.toLower c}") lib.upperChars) module;
      zip = pkgs.fetchurl {
        url = "https://proxy.golang.org/${escaped}/@v/${version}.zip";
        inherit hash;
      };
      upstream =
        pkgs.runCommand "${baseNameOf module}-${version}-source"
          {
            nativeBuildInputs = [ pkgs.unzip ];
          }
          ''
            unzip -q ${zip}
            mv ${module}@${version} "$out"
          '';
      tree = recipe version upstream;
    in
    {
      inherit
        escaped
        module
        version
        zip
        upstream
        tree
        ;
    };

  portsFor = name: recipe: lib.mapAttrs (prepare name recipe) releases.${name};

  # The distribution's clang knows the wasm32-unknown-linux-musl target.
  generationCC = "${llvm-toolchain}/bin/clang";
  # The port's cmd/cgo reads the WebAssembly objects clang produces.
  go = buildPackages.go-toolchain;

  makeSys =
    version: xSysUpstream:
    pkgs.runCommand "golang-x-sys-${version}-wasm32-linux"
      {
        nativeBuildInputs = [
          go
          pkgs.bash
          pkgs.gawk
          pkgs.gnused
          pkgs.patch
        ];
      }
      ''
        cp -r ${xSysUpstream} $out
        chmod -R u+w $out
        patch --fuzz=0 --no-backup-if-mismatch -p1 -d $out < ${./x-sys-types-wasm.patch}
        substituteInPlace $out/unix/linux/types.go \
          --replace-fail 'defined(__aarch64__) || (defined(__mips__)' 'defined(__aarch64__) || defined(__wasm__) || (defined(__mips__)'
        substituteInPlace $out/cpu/cpu_linux.go \
          --replace-fail '!arm64' '!arm64 && !wasm32'
        # Older releases predate wasip1/wasm32's cpu_wasmx.go.
        if [ ! -f $out/cpu/cpu_wasm32.go ] && [ -f $out/cpu/cpu_wasm.go ]; then
          sed 's|^//go:build wasm$|//go:build wasm \|\| wasm32|' \
            $out/cpu/cpu_wasm.go > $out/cpu/cpu_wasmx.go
          rm $out/cpu/cpu_wasm.go
          substituteInPlace $out/cpu/endian_little.go \
            --replace-fail '|| wasm' '|| wasm || wasm32'
        fi
        cd $out/unix
        export HOME=$TMPDIR
        export GOCACHE=$TMPDIR/go-cache
        export GOMAXPROCS=$NIX_BUILD_CORES
        # Older releases predate the timespec fields in Linux taskstats.
        if ! grep -q '^type KernelTimespec ' linux/types.go; then
          echo 'type KernelTimespec C.struct___kernel_timespec' >>linux/types.go
        fi
        mkdir -p linux/abi
        # x/sys 0.48+ expects glibc's sys/pidfd.h. Use the UAPI definitions
        # with musl's existing fcntl.h, avoiding a second definition of flock.
        # Flatten the anonymous struct so cgo names the four coredump fields.
        mkdir -p linux/sys
        {
          grep '^#define PIDFD_' ${sysroot}/include/linux/fcntl.h
          sed -e '/^#include <linux\/fcntl.h>/d' \
            -e '/struct .*coredump info.*{/,/};/ { /{/d; /};/d; }' \
            ${sysroot}/include/linux/pidfd.h
        } >linux/sys/pidfd.h
        for bit in $(seq 0 63); do
          printf '#define BITFIELD_MASK_%s (1ULL << %s)\n' "$bit" "$bit"
        done > linux/abi/abi.h

        # wasm32 uses asm-generic syscall numbers and the ILP32 Linux constant
        # encodings. The descriptions and generated wrappers are architecture
        # neutral; the type file below comes from the actual distro headers.
        #
        # Timespec and Timeval follow musl's time64 layout, so the socket
        # timeout and timestamp options are musl's time64 values, which select
        # the kernel's 64-bit timeval variants.
        cp zerrors_linux_386.go zerrors_linux_wasm32.go
        substituteInPlace zerrors_linux_wasm32.go \
          --replace-fail '386 && linux' 'wasm32 && linux' \
          --replace-fail 'SO_RCVTIMEO                      = 0x14' 'SO_RCVTIMEO                      = 0x42' \
          --replace-fail 'SO_SNDTIMEO                      = 0x15' 'SO_SNDTIMEO                      = 0x43' \
          --replace-fail 'SO_TIMESTAMPNS                   = 0x23' 'SO_TIMESTAMPNS                   = 0x40' \
          --replace-fail 'SO_TIMESTAMPING                  = 0x25' 'SO_TIMESTAMPING                  = 0x41' \
          --replace-fail 'SCM_TIMESTAMPNS                  = 0x23' 'SCM_TIMESTAMPNS                  = 0x40' \
          --replace-fail 'SCM_TIMESTAMPING                 = 0x25' 'SCM_TIMESTAMPING                 = 0x41'
        substituteInPlace zerrors_linux.go \
          --replace-fail 'SO_TIMESTAMP                                = 0x1d' 'SO_TIMESTAMP                                = 0x3f' \
          --replace-fail 'SCM_TIMESTAMP                               = 0x1d' 'SCM_TIMESTAMP                               = 0x3f'
        # The asm-generic numbers are shared with arm64. Add the entries only
        # 32-bit targets have.
        cp zsysnum_linux_arm64.go zsysnum_linux_wasm32.go
        substituteInPlace zsysnum_linux_wasm32.go \
          --replace-fail 'arm64 && linux' 'wasm32 && linux'
        cat >>zsysnum_linux_wasm32.go <<'SYSNUM'

        const (
        	SYS_SYNC_FILE_RANGE2             = 84
        	SYS_CLOCK_GETTIME64              = 403
        	SYS_CLOCK_SETTIME64              = 404
        	SYS_CLOCK_ADJTIME64              = 405
        	SYS_CLOCK_GETRES_TIME64          = 406
        	SYS_CLOCK_NANOSLEEP_TIME64       = 407
        	SYS_TIMER_GETTIME64              = 408
        	SYS_TIMER_SETTIME64              = 409
        	SYS_TIMERFD_GETTIME64            = 410
        	SYS_TIMERFD_SETTIME64            = 411
        	SYS_UTIMENSAT_TIME64             = 412
        	SYS_PSELECT6_TIME64              = 413
        	SYS_PPOLL_TIME64                 = 414
        	SYS_IO_PGETEVENTS_TIME64         = 416
        	SYS_RECVMMSG_TIME64              = 417
        	SYS_MQ_TIMEDSEND_TIME64          = 418
        	SYS_MQ_TIMEDRECEIVE_TIME64       = 419
        	SYS_SEMTIMEDOP_TIME64            = 420
        	SYS_RT_SIGTIMEDWAIT_TIME64       = 421
        	SYS_FUTEX_TIME64                 = 422
        	SYS_SCHED_RR_GET_INTERVAL_TIME64 = 423
        )
        SYSNUM

        # cgo records -objdir in the generated header, so it is relative: a
        # path under the build directory would make the port differ per builder.
        GOOS=linux GOARCH=wasm32 CGO_ENABLED=1 \
          CC="${generationCC} --target=wasm32-unknown-linux-musl --sysroot=${sysroot}" \
          go tool cgo -objdir cgo-obj -godefs -- -Wall '-Wno-error=#warnings' \
            -fsigned-char -I$PWD/linux linux/types.go \
          | env -u GOOS -u GOARCH GOOS_TARGET=linux GOARCH_TARGET=wasm32 \
            GOLANG_SYS_BUILD=docker go run mkpost.go \
          > ztypes_linux_wasm32.go
        # The synthetic headers, cgo's objects and generator edits are build
        # inputs only.
        rm -r linux cgo-obj
        cp -r ${xSysUpstream}/unix/linux .
        substituteInPlace ztypes_linux.go \
          --replace-fail '//go:build linux' '//go:build linux && !wasm32'

        # musl's struct stat is deliberately opaque, so cgo cannot name it.
        # Its layout is nevertheless a stable part of the wasm32 Linux ABI and
        # is shared with the standard library port.
        substituteInPlace ztypes_linux_wasm32.go \
          --replace-fail 'type Stat_t _cgopackage.Incomplete' 'type Stat_t struct {
              Dev       uint64
              Ino       uint64
              Mode      uint32
              Nlink     uint32
              Uid       uint32
              Gid       uint32
              Rdev      uint64
              X__pad    uint64
              Size      int64
              Blksize   int32
              X__pad2   int32
              Blocks    int64
              Atim      Timespec
              Mtim      Timespec
              Ctim      Timespec
              X__unused [2]uint32
          }'
        if grep -E '_Ctype_|_cgopackage\.Incomplete' ztypes_linux_wasm32.go; then
          echo "unresolved C types in generated Go bindings" >&2
          exit 1
        fi

        substituteInPlace endian_little.go \
          --replace-fail '386 || amd64' '386 || wasm32 || amd64'

        install -m644 ${./x-sys-syscall-linux-wasm32.go} syscall_linux_wasm32.go

        # wasm32 forwards raw calls to the standard syscall package, which
        # makes the host call.
        substituteInPlace syscall_unix_gc.go \
          --replace-fail '&& gc' '&& gc && !(linux && wasm32)'
        substituteInPlace syscall_linux_gc.go \
          --replace-fail '&& gc' '&& gc && !wasm32'
        install -m644 ${./syscall_gc_wasm32.go} syscall_gc_wasm32.go

        # The kernel takes i386-style 32-bit slots: split 64-bit arguments.
        env -u GOOS -u GOARCH GOOS_TARGET=linux GOLANG_SYS_BUILD=docker \
          go run mksyscall.go -l32 -tags linux,wasm32 syscall_linux_wasm32.go \
          > zsyscall_linux_wasm32.go

        # The merged Linux wrappers pass Go-native structs straight to the
        # kernel. Calls whose structures contain time64 values switch to the
        # *_time64 entries. Calls with structures the kernel only offers in a
        # time32 layout are renamed out of the way; syscall_linux_wasm32.go
        # provides converting replacements.
        substituteInPlace zsyscall_linux.go \
          --replace-fail 'Syscall(SYS_CLOCK_GETRES,' 'Syscall(SYS_CLOCK_GETRES_TIME64,' \
          --replace-fail 'Syscall(SYS_CLOCK_GETTIME,' 'Syscall(SYS_CLOCK_GETTIME64,' \
          --replace-fail 'Syscall(SYS_CLOCK_SETTIME,' 'Syscall(SYS_CLOCK_SETTIME64,' \
          --replace-fail 'Syscall6(SYS_CLOCK_NANOSLEEP,' 'Syscall6(SYS_CLOCK_NANOSLEEP_TIME64,' \
          --replace-fail 'Syscall6(SYS_UTIMENSAT,' 'Syscall6(SYS_UTIMENSAT_TIME64,' \
          --replace-fail 'Syscall(SYS_TIMERFD_GETTIME,' 'Syscall(SYS_TIMERFD_GETTIME64,' \
          --replace-fail 'Syscall6(SYS_TIMERFD_SETTIME,' 'Syscall6(SYS_TIMERFD_SETTIME64,' \
          --replace-fail 'Syscall6(SYS_PSELECT6,' 'Syscall6(SYS_PSELECT6_TIME64,' \
          --replace-fail 'func ppoll(' 'func ppollUnmarshaled(' \
          --replace-fail 'func Nanosleep(' 'func nanosleepTime32(' \
          --replace-fail 'func Settimeofday(' 'func settimeofdayTime32(' \
          --replace-fail 'func Adjtimex(' 'func adjtimexTime32(' \
          --replace-fail 'func ClockAdjtime(' 'func clockAdjtimeTime32(' \
          --replace-fail 'func Getrusage(' 'func getrusageUnmarshaled(' \
          --replace-fail 'func wait4(' 'func wait4Unmarshaled(' \
          --replace-fail 'func Waitid(' 'func waitidUnmarshaled(' \
          --replace-fail 'func getitimer(' 'func getitimerTime32(' \
          --replace-fail 'func setitimer(' 'func setitimerTime32('
        install -m644 ${./x-sys-abi-wasm32_test.go} wasm32_abi_linux_test.go

        # x/sys merges declarations shared across Linux architectures into
        # these files. Keep the upstream definitions for every other target.
        for file in zerrors_linux.go zsyscall_linux.go syscall_linux.go; do
          sed -e '1i//go:build linux && wasm32\n' -e '/^\/\/go:build linux$/d' \
            "$file" > "wasm32_$file"
          sed -e '1i//go:build linux && !wasm32\n' -e '/^\/\/go:build linux$/d' \
            "${xSysUpstream}/unix/$file" > "$file"
        done

        gofmt -w syscall_linux_wasm32.go syscall_gc_wasm32.go \
          ztypes_linux_wasm32.go zsyscall_linux_wasm32.go zsysnum_linux_wasm32.go
      '';

  xTerm = pkgs.fetchFromGitHub {
    owner = "golang";
    repo = "term";
    rev = "v0.45.0";
    hash = "sha256-vPBeJkepEZ1D9k4oaV20IuQlVmfAFv15KQgnhl9MNgw=";
  };

  makeNet =
    version: xNetUpstream:
    pkgs.runCommand "golang-x-net-${version}-wasm32-linux" { } ''
      cp -r ${xNetUpstream} $out
      chmod -R u+w $out
      substituteInPlace $out/internal/socket/cmsghdr_linux_32bit.go \
        --replace-fail 'ppc) && linux' 'ppc || wasm32) && linux'
      substituteInPlace $out/internal/socket/iovec_32bit.go \
        --replace-fail 'ppc) && (darwin' 'ppc || (linux && wasm32)) && (darwin'
      substituteInPlace $out/internal/socket/msghdr_linux_32bit.go \
        --replace-fail 'ppc) && linux' 'ppc || wasm32) && linux'
      # recvmmsg and sendmmsg take a time32 timeout on wasm32.
      substituteInPlace $out/internal/socket/rawconn_mmsg.go \
        --replace-fail '//go:build linux' '//go:build linux && !wasm32'
      substituteInPlace $out/internal/socket/rawconn_nommsg.go \
        --replace-fail '//go:build !linux' '//go:build !linux || wasm32'
      substituteInPlace $out/internal/socket/sys_linux.go \
        --replace-fail '!s390x && !386' '!s390x && !386 && !wasm32'
      substituteInPlace $out/internal/socket/mmsghdr_unix.go \
        --replace-fail 'aix || linux || netbsd' 'aix || (linux && !wasm32) || netbsd'
      # Generated socket structures have the same ILP32 layout as on arm.
      for f in internal/socket/zsys_linux ipv4/zsys_linux ipv6/zsys_linux; do
        cp $out/''${f}_arm.go $out/''${f}_wasm32.go
      done
    '';

  sys = portsFor "golang.org/x/sys" makeSys;
  net = portsFor "golang.org/x/net" makeNet;
  sqlite = portsFor "github.com/mattn/go-sqlite3" (
    version: src:
    pkgs.applyPatches {
      name = "go-sqlite3-${version}-wasm32-linux";
      inherit src;
      patches = [ ./go-sqlite3-wasm.patch ];
    }
  );
  bbolt = portsFor "go.etcd.io/bbolt" (
    version: src:
    pkgs.runCommand "bbolt-${version}-wasm32-linux" { } ''
      cp -r ${src} $out
      chmod -R u+w $out
      install -m644 ${./bbolt_wasm32.go} $out/internal/common/bolt_wasm32.go
    ''
  );
  prepared = lib.concatMap builtins.attrValues [
    sys
    net
    sqlite
    bbolt
  ];

  ports =
    pkgs.runCommand "go-wasm-ports"
      {
        nativeBuildInputs = [ pkgs.go_1_27 ];
      }
      ''
        export HOME="$PWD" GOPATH="$PWD" GO111MODULE=off
        # Use Go's vendored hash implementation without a separate module fetch.
        mkdir -p src/golang.org/x "$out"
        ln -s "$(go env GOROOT)/src/cmd/vendor/golang.org/x/mod" src/golang.org/x/mod
        go build -o mkindex ${./index.go}

        ${lib.concatMapStrings (
          {
            module,
            escaped,
            version,
            zip,
            upstream,
            tree,
          }:
          ''
            cmp ${upstream}/go.mod ${tree}/go.mod
            mkdir -p "$out/${dirOf escaped}"
            ln -s ${tree} "$out/${escaped}@${version}"
            ./mkindex ${module} ${version} ${zip} ${tree} >> "$out/ports.txt"
          ''
        ) prepared}
      '';

  goSqlite3 = sqlite."v1.14.50".tree;
  xSys = sys."v0.47.0".tree;
  xNet = net."v0.57.0".tree;
  xCrypto = pkgs.fetchFromGitHub {
    owner = "golang";
    repo = "crypto";
    rev = "v0.54.0";
    hash = "sha256-7dZVbrJ4lVKThJWaOGc4bJTdzJBlRLAx/vSHeWFyor8=";
  };
in
ports.overrideAttrs {
  meta.hydraPlatforms = [ ];
  passthru = {
    inherit
      prepared
      goSqlite3
      xCrypto
      xNet
      xSys
      xTerm
      ;
  };
}
