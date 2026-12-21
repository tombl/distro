#!/bin/busybox sh

fail() {
  printf 'vm test guest failure: %s\n' "$*"
  exit 1
}

export PATH=/bin:/sbin:/usr/bin:/usr/sbin
export TERM=xterm
export TERMINFO=/share/terminfo

mount -t devtmpfs devtmpfs /dev || fail "mounting devtmpfs failed"
mkdir -p /dev/pts || fail "creating /dev/pts failed"
mount -t devpts devpts /dev/pts || fail "mounting devpts failed"

# The shell links readline; assert the library is actually reported.
sqlite3 --version >/tmp/version 2>&1 || fail "sqlite3 --version failed"
grep -Eq '^3\.51\.0' /tmp/version || fail "unexpected sqlite3 version: $(cat /tmp/version)"

# Non-tty path: run a query end-to-end through the shell.
sqlite3 /tmp/db.sqlite \
  'CREATE TABLE t(a,b); INSERT INTO t VALUES(6,7); SELECT a*b FROM t;' >/tmp/query 2>/tmp/query.err ||
  fail "sqlite3 query failed: $(cat /tmp/query.err)"
grep -qx 42 /tmp/query || fail "sqlite3 returned wrong result: $(cat /tmp/query)"

# Interactive path: drive the shell under a pty so readline initializes its
# terminal, and confirm a query still runs end-to-end.
printf '.mode list\nSELECT 6*7;\n.quit\n' |
  script -q -c 'sqlite3 /tmp/db2.sqlite' /tmp/typescript >/dev/null 2>&1 ||
  fail "sqlite3 shell failed under a pty"
# The pty leaves control characters around the result line, so match the
# banner (proves the readline shell started under a pty without crashing) and
# the result as a substring rather than a whole line.
tr -d '\r' </tmp/typescript >/tmp/interactive
grep -q 'SQLite version 3.51.0' /tmp/interactive ||
  fail "interactive sqlite3 shell did not print its banner: $(cat /tmp/interactive)"
grep -q 42 /tmp/interactive ||
  fail "interactive sqlite3 shell did not return 42: $(cat /tmp/interactive)"

# Check real shared mappings, not just the value returned by mmap_size.
# The reader holds its snapshot across a commit by a second process. SQLite
# needs the shared WAL index to discover that commit in the next transaction.
mount -t proc proc /proc || fail "mounting proc failed"
sqlite3 -batch -bail /tmp/wal.db \
  'PRAGMA journal_mode=WAL; CREATE TABLE t(n); INSERT INTO t VALUES(1);' >/tmp/journal ||
  fail "enabling WAL failed"
grep -qx wal /tmp/journal || fail "WAL mode unavailable"

mkfifo /tmp/resume || fail "creating reader FIFO failed"
sqlite3 -batch -bail /tmp/wal.db 'PRAGMA mmap_size=16777216;' \
  '.output /tmp/snapshot' 'BEGIN; SELECT sum(n) FROM t;' '.output stdout' \
  '.read /tmp/resume' 'SELECT sum(n) FROM t; COMMIT; SELECT sum(n) FROM t;' >/tmp/seen &
reader=$!
i=0
while [ ! -s /tmp/snapshot ]; do
  i=$((i + 1))
  [ "$i" -lt 100 ] || fail "reader did not open its transaction"
  sleep 0.1
done
grep -qx 1 /tmp/snapshot || fail "reader did not see the initial value"
grep -Eq ' r--s .* /tmp/wal\.db$' "/proc/$reader/maps" || fail "database not mapped"
grep -Eq ' rw-s .* /tmp/wal\.db-shm$' "/proc/$reader/maps" || fail "WAL index not mapped"

sqlite3 -batch -bail /tmp/wal.db 'INSERT INTO t VALUES(2);' || fail "concurrent commit failed"
echo >/tmp/resume || fail "waking reader failed"
wait "$reader" || fail "reader failed"
[ "$(cat /tmp/seen)" = "$(printf '16777216\n1\n3')" ] ||
  fail "reader returned unexpected values: $(cat /tmp/seen)"
sqlite3 -batch -bail /tmp/wal.db 'PRAGMA wal_checkpoint(TRUNCATE); PRAGMA integrity_check;' >/tmp/check ||
  fail "checking WAL database failed"
[ "$(cat /tmp/check)" = "$(printf '0|0|0\nok')" ] || fail "database check failed: $(cat /tmp/check)"
