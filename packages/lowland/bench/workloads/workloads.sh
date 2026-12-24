# shellcheck shell=sh
# Runs workloads in a machine or natively: sh workloads.sh REPS NAME...
#
# $BENCH is bench.c's program, $INPUTS the source archives, and /work an empty
# tmpfs. What isn't timed prepares a workload or checks it. The first
# repetition is cold: the guest has not compiled the programs' wasm yet.
set -eu
reps=$1
shift
# Without an identity, Git looks for the hostname in DNS, and neither side has a
# nameserver: musl gives up after five seconds.
export GIT_COMMITTER_NAME=bench GIT_COMMITTER_EMAIL=bench@example.com
export HOME=/work LC_ALL=C TZ=UTC GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0
export CC=cc AR=ar RANLIB=ranlib CFLAGS=-O2 LD=wasm-ld

timed() { "$BENCH" time "$@" >>/work/times 2>/work/log </dev/null || {
  tail -20 /work/log >&2
  exit 1
}; }
quiet() { "$@" >/work/log 2>&1 </dev/null || {
  tail -20 /work/log >&2
  exit 1
}; }
source_of() {
  rm -rf "/work/$1"
  mkdir "/work/$1"
  tar xzf "$INPUTS/$1.tar.gz" -C "/work/$1" --strip-components=1
  cd "/work/$1"
}

# Autoconf can't run what it compiles on the native side, so both cross-compile.
configure_xz() {
  "$@" ./configure --build=x86_64-pc-linux-gnu --host=wasm32-unknown-linux-musl \
    --disable-shared --disable-nls --disable-threads --disable-sandbox --disable-doc --disable-scripts
}

run() {
  cd /work
  case $1 in
  untar)
    rm -rf git && mkdir git
    timed untar tar xzf "$INPUTS/git.tar.gz" -C git
    rm -rf git
    ;;
  zlib-configure) source_of zlib && timed "$1" ./configure --static ;;
  zlib-make-j*)
    source_of zlib && quiet ./configure --static
    timed "$1" make "-${1##*-}"
    test -f libz.a
    ;;
  xz-configure) source_of xz && configure_xz timed "$1" ;;
  xz-make-j*)
    if [ -f xz/Makefile ]; then cd xz && quiet make clean; else source_of xz && configure_xz quiet; fi
    timed "$1" make "-${1##*-}"
    test -f src/xz/xz
    ;;
  sqlite-compile)
    [ -f sqlite/sqlite3.c ] || source_of sqlite
    cd /work/sqlite
    quiet cc --version
    # The guest has no shared memory for the write-ahead log.
    timed "$1" cc -O2 -DSQLITE_OMIT_WAL=1 -DSQLITE_MAX_MMAP_SIZE=0 -c sqlite3.c -o sqlite3.o
    ;;
  sqlite-link)
    cd /work/sqlite
    [ -f shell.o ] || quiet cc -O1 -DSQLITE_OMIT_WAL=1 -c shell.c -o shell.o
    timed "$1" cc shell.o sqlite3.o -o sqlite3 -lm
    ;;
  git-clone)
    rm -rf clone
    timed "$1" git clone -q "file://$INPUTS/repo.git" clone
    ;;
  git-status)
    [ -d clone ] || quiet git clone -q "file://$INPUTS/repo.git" clone
    timed "$1" git -C clone status --short
    ;;
  loop-200)
    # shellcheck disable=SC2016
    timed "$1" sh -c 'i=0; while [ $i -lt 200 ]; do /bin/env true; i=$((i + 1)); done'
    ;;
  pipe-256M) timed "$1" sh -c 'head -c 268435456 /dev/zero | cat | wc -c' ;;
  micro) "$BENCH" micro >>/work/times ;;
  *) echo "no workload named $1" >&2 && exit 2 ;;
  esac
}

: >/work/times
rep=0
while [ "$rep" -lt "$reps" ]; do
  for name in "$@"; do run "$name"; done
  rep=$((rep + 1))
done
cat /work/times
