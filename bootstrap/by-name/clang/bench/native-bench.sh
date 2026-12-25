#!/usr/bin/env bash
# The native half of the compiler benchmark: the same steps as guest-bench.sh,
# run with the build toolchain (same LLVM fork and version, same target and
# platform flags through the SDK's clang config) on the host.
#
# usage: native-bench.sh <sdk> <inputs> <jobs> [steps...]
# Needs GNU time as `time` on PATH (nix shell nixpkgs#time).
set -euo pipefail
sdk=$1 inputs=$2 jobs=$3
shift 3
steps=${*:-version hello sqlite-O0 sqlite-O2 zlib}
cc=$sdk/bin/wasm32-unknown-linux-musl-cc
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
cp "$inputs"/hello.c "$inputs"/sqlite3.i .
timebin=$(command -v time)

want() {
  case " $steps " in *" $1 "*) return 0 ;; esac
  return 1
}
step() {
  local name=$1
  shift
  local start=$EPOCHREALTIME
  "$timebin" -o "$work/t" -f "%e %U %S %M" "$@" >"$work/log" 2>&1 || {
    cat "$work/log"
    exit 1
  }
  local end=$EPOCHREALTIME
  read -r _ user sys rss <"$work/t"
  wall=$(echo "$end - $start" | bc)
  printf '%-18s wall %7.3f  cpu %7.3f  rss %5d MiB\n' "$name" "$wall" "$(echo "$user + $sys" | bc)" "$((rss / 1024))"
}

if want version; then for i in 1 2 3; do step "version-$i" "$cc" --version; done; fi
if want hello; then
  for i in 1 2 3 4 5; do step "hello-c-$i" "$cc" -O2 -c hello.c -o hello.o; done
  for i in 1 2 3; do step "hello-link-$i" "$cc" -O2 hello.c -o hello; done
fi
if want exec; then
  printf 'int main(void) { return 0; }\n' >empty.c
  cc -O2 empty.c -o empty
  # shellcheck disable=SC2016 # expanded by the inner shell
  step exec-empty-x100 sh -c 'i=0; while [ $i -lt 100 ]; do ./empty; i=$((i + 1)); done'
fi
if want sqlite-O0; then for i in 1 2 3; do step "sqlite-O0-$i" "$cc" -O0 -c sqlite3.i -o sqlite3.o -w; done; fi
if want sqlite-O2; then for i in 1 2; do step "sqlite-O2-$i" "$cc" -O2 -c sqlite3.i -o sqlite3.o -w; done; fi
if want zlib; then
  mkdir zlib && tar -xzf "$inputs"/zlib.tar.gz -C zlib --strip-components=1
  chmod -R u+w zlib
  cd zlib
  step zlib-configure env CC="$cc" AR=llvm-ar RANLIB=llvm-ranlib CFLAGS=-O2 ./configure --static
  step zlib-make make -j"$jobs" libz.a example minigzip
  step zlib-clean make clean
  step zlib-make-j1 make -j1 libz.a example minigzip
fi
