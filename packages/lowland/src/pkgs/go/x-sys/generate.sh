#!/usr/bin/env bash
# Writes ../patches/x-sys.patch, the port of golang.org/x/sys to linux/wasm32.
#
#   generate.sh UPSTREAM INCLUDE
#
# UPSTREAM is the unpacked module at the version pinned in ports.ts, and
# INCLUDE the guest's C headers, usr/include in the build seed. It needs a
# native build of our Go fork and a Clang on PATH.
#
# Go, the kernel and musl all use 32-bit words here, so most files are those
# of another 32-bit Linux. The types come from the guest's own headers.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
upstream=$(realpath "$1")
include=$(realpath "$2")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp -r "$upstream" "$work/a"
chmod -R u+w "$work/a"
cd "$work"
git init -q
git add a
git -c user.name=x -c user.email=x commit -qm upstream
cd a

# Replaces text that must be there, so that a new release can't skip an edit.
edit() { # FILE FROM TO
  F=$2 T=$3 perl -0pi -e '$n = s/\Q$ENV{F}\E/$ENV{T}/g; die "$ARGV: no $ENV{F}\n" unless $n' "$1"
}

edit cpu/cpu_linux.go '!arm64' '!arm64 && !wasm32'

cd unix
# cgo reads types.go with the guest's headers. x/sys expects glibc's
# sys/pidfd.h, and cgo needs names for the fields of its anonymous struct.
cp -r linux "$work/linux"
patch -s --fuzz=0 --no-backup-if-mismatch -p3 -d "$work/linux" <"$here/types.patch"
edit "$work/linux/types.go" 'defined(__aarch64__) || (defined(__mips__)' \
  'defined(__aarch64__) || defined(__wasm__) || (defined(__mips__)'
mkdir "$work/linux/sys" "$work/linux/abi"
{
  grep '^#define PIDFD_' "$include/linux/fcntl.h"
  sed -e '/^#include <linux\/fcntl.h>/d' \
    -e '/struct .*coredump info.*{/,/};/ { /{/d; /};/d; }' "$include/linux/pidfd.h"
} >"$work/linux/sys/pidfd.h"
for bit in $(seq 0 63); do
  echo "#define BITFIELD_MASK_$bit (1ULL << $bit)"
done >"$work/linux/abi/abi.h"

mkdir "$work/obj"
GOOS=linux GOARCH=wasm32 CGO_ENABLED=1 GOFLAGS=-mod=mod \
  CC="clang --target=wasm32-unknown-linux-musl -nostdlibinc -isystem $include" \
  go tool cgo -objdir "$work/obj" -godefs -- -Wall '-Wno-error=#warnings' \
  -fsigned-char "-I$work/linux" "$work/linux/types.go" |
  GOOS_TARGET=linux GOARCH_TARGET=wasm32 GOLANG_SYS_BUILD=docker go run mkpost.go |
  sed "s|$work/||g" >ztypes_linux_wasm32.go
# musl keeps the end of struct stat to itself, so cgo can't name its fields.
edit ztypes_linux_wasm32.go 'type Stat_t _cgopackage.Incomplete' 'type Stat_t struct {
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
# It also hides TCSETS2, which types.go looks for to pick struct termios2.
# Every other port of x/sys has its speeds.
edit ztypes_linux_wasm32.go '	Cc    [19]uint8' '	Cc    [19]uint8
	Ispeed uint32
	Ospeed uint32'
# Programs convert this to and from syscall.Timespec, so the names must match.
edit ztypes_linux_wasm32.go '	Sec  int64
	Nsec int32
	_    [4]byte' '	Sec       int64
	Nsec      int32
	Pad_cgo_0 [4]byte'
# That has every type, those that other systems share included.
edit ztypes_linux.go "//go:build linux" "//go:build linux && !wasm32"
if grep -nE '_Ctype_|_cgopackage' ztypes_linux_wasm32.go; then exit 1; fi

# There is no mmap(). Leave out its functions, so that a program that needs it
# doesn't compile. They go to a file of their own, which can have a build tag.
{
  sed -n '1,/^package/p' syscall_unix.go
  printf '\nimport (\n\t"sync"\n\t"unsafe"\n)\n\n'
  sed -n '/^\/\/ Mmap manager/,/^func Read(/p' syscall_unix.go | sed '$d'
} >mmap_unix.go
edit mmap_unix.go ' linux ' ' (linux && !wasm32) '
sed -i '/^\/\/ Mmap manager/,/^func Read(/{/^func Read(/!d}' syscall_unix.go
edit mremap.go 'linux ||' '(linux && !wasm32) ||'

# The kernel lacks these for the same reason, and each call would fail.
for name in Madvise Mlock Mlockall Mprotect Msync Munlock Munlockall; do
  N=$name perl -0pi -e '
    $n = s{^func $ENV{N}\(.*?^\}\n\n(// THIS FILE IS GENERATED[^\n]*\n\n)?}{}ms
      || s{^//sys\t$ENV{N}\([^\n]*\n}{}m;
    die "$ARGV: no $ENV{N}\n" unless $n' zsyscall_linux.go syscall_linux.go
done

edit endian_little.go '386 || amd64' '386 || wasm32 || amd64'
edit syscall_unix_gc.go '&& gc' '&& gc && !(linux && wasm32)'
edit syscall_linux_gc.go '&& gc' '&& gc && !wasm32'
cp "$here/syscall_gc_wasm32.go" "$here/syscall_linux_wasm32.go" .

# musl uses the kernel's 64-bit times, and so the socket options for them.
cp zerrors_linux_386.go zerrors_linux_wasm32.go
edit zerrors_linux_wasm32.go '386 && linux' 'wasm32 && linux'
sed -i -E \
  -e 's/^(\tSO_RCVTIMEO +=) 0x14$/\1 0x42/' -e 's/^(\tSO_SNDTIMEO +=) 0x15$/\1 0x43/' \
  -e 's/^(\tS(O|CM)_TIMESTAMPNS +=) 0x23$/\1 0x40/' \
  -e 's/^(\tS(O|CM)_TIMESTAMPING +=) 0x25$/\1 0x41/' zerrors_linux_wasm32.go
[ "$(grep -cE 'S(O|CM)_(RCVTIMEO|SNDTIMEO|TIMESTAMPNS|TIMESTAMPING) += 0x4[0-3]$' zerrors_linux_wasm32.go)" = 6 ]
sed -i -E 's/^(\tS(O|CM)_TIMESTAMP +=) 0x1d$/\1 0x3f/' zerrors_linux.go
[ "$(grep -cE 'S(O|CM)_TIMESTAMP += 0x3f$' zerrors_linux.go)" = 2 ]

# The numbers are the generic ones, which arm64 has too, and those that only
# 32-bit systems have.
cp zsysnum_linux_arm64.go zsysnum_linux_wasm32.go
edit zsysnum_linux_wasm32.go 'arm64 && linux' 'wasm32 && linux'
cat >>zsysnum_linux_wasm32.go <<'NUMBERS'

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
NUMBERS

GOOS_TARGET=linux GOLANG_SYS_BUILD=docker \
  go run mksyscall.go -l32 -tags linux,wasm32 syscall_linux_wasm32.go >zsyscall_linux_wasm32.go

# Wrappers that all of Linux shares pass Go's structures to the kernel as they
# are. Use the entry points for 64-bit times, and leave the calls that have
# none to syscall_linux_wasm32.go, which converts them.
for name in CLOCK_GETRES:_TIME64 CLOCK_GETTIME:64 CLOCK_SETTIME:64 CLOCK_NANOSLEEP:_TIME64 \
  UTIMENSAT:_TIME64 TIMERFD_GETTIME:64 TIMERFD_SETTIME:64 PSELECT6:_TIME64; do
  edit zsyscall_linux.go "(SYS_${name%:*}," "(SYS_${name%:*}${name#*:},"
done
for name in ppoll Nanosleep Settimeofday Adjtimex ClockAdjtime Getrusage wait4 Waitid \
  getitimer setitimer; do
  edit zsyscall_linux.go "func $name(" "func ${name}Shared("
done
gofmt -w ./*_wasm32.go

cd "$work"
git add -A a

{
  echo "System calls, types and constants for linux/wasm32. x-sys/generate.sh writes"
  echo "this file."
  echo
  git diff --cached --relative=a -C --find-copies-harder -l0 --no-color
} >"$here/../patches/x-sys.patch"
