#!/bin/busybox sh

fail() {
  printf 'vm test guest failure: %s\n' "$*"
  exit 1
}

export PATH=/bin:/sbin:/usr/bin:/usr/sbin

# ash gives background jobs /dev/null as stdin when job control is off.
mount -t devtmpfs devtmpfs /dev || fail "mounting devtmpfs failed"
mount -t proc proc /proc || fail "mounting proc failed"
/vm-test-setup-dev-fd || fail "creating /dev/fd links failed"
ip link set lo up || fail "bringing up loopback failed"

# POSIX timers are available to nc's -w deadline and wget's progress timer.
# Socket readiness is observed via /proc and the host VM deadline fails a hang;
# all network results remain hard assertions. The package's process check also
# asserts timer-driven termination of a sleeping task.

wait_for_socket() {
  table=$1
  port=$2
  state=$3
  pid=$4
  service=$5
  attempts=0

  while kill -0 "$pid" 2>/dev/null; do
    # A server on every address, IPv4 included, is only in the second file.
    if awk -v port=":$port" -v state="$state" \
      '$2 ~ port "$" && $4 == state { found = 1 } END { exit !found }' \
      "/proc/net/$table" "/proc/net/${table}6"; then
      return
    fi
    attempts=$((attempts + 1))
    [ "$attempts" -lt 100000 ] || fail "$service did not publish its listening socket"
  done
  fail "$service exited before publishing its listening socket"
}

mkdir -p /tmp/www || fail "creating document root failed"
printf '%s\n' network-content >/tmp/www/index.html || fail "creating HTTP fixture failed"
httpd -f -p 127.0.0.1:18080 -h /tmp/www &
httpd_pid=$!
wait_for_socket tcp 46A0 0A "$httpd_pid" httpd

wget -q -O /tmp/download http://127.0.0.1:18080/index.html ||
  fail "wget failed to fetch from httpd"
grep -qx network-content /tmp/download || fail "wget downloaded the wrong content"

printf 'GET /index.html HTTP/1.0\r\n\r\n' | nc -w 2 127.0.0.1 18080 >/tmp/http-response ||
  fail "nc failed to connect to httpd"
grep -q network-content /tmp/http-response || fail "nc did not receive the HTTP response"

kill "$httpd_pid" 2>/dev/null || :
wait "$httpd_pid" 2>/dev/null || :

mkdir -p /tmp/ftp || fail "creating FTP root failed"
printf '%s\n' listing-content >/tmp/ftp/listing-file || fail "creating FTP fixture failed"
tcpsvd 127.0.0.1 18083 ftpd /tmp/ftp &
ftpd_pid=$!
nc -l -p 18084 >/tmp/ftp-listing &
ftp_data_pid=$!
wait_for_socket tcp 46A3 0A "$ftpd_pid" ftpd
wait_for_socket tcp 46A4 0A "$ftp_data_pid" "FTP data listener"
printf 'USER anonymous\r\nPASS guest\r\nPORT 127,0,0,1,70,164\r\nLIST\r\nQUIT\r\n' |
  nc -w 2 127.0.0.1 18083 >/tmp/ftp-control || fail "FTP control connection failed"
wait "$ftp_data_pid" || fail "FTP data connection failed"
grep -q listing-file /tmp/ftp-listing || fail "ftpd returned an empty directory listing"
kill "$ftpd_pid" 2>/dev/null || :
wait "$ftpd_pid" 2>/dev/null || :

tcpsvd 127.0.0.1 18081 /bin/echo tcp-service &
tcpsvd_pid=$!
wait_for_socket tcp 46A1 0A "$tcpsvd_pid" tcpsvd
nc -w 2 127.0.0.1 18081 </dev/null >/tmp/tcp-service-response ||
  fail "nc failed to connect to tcpsvd"
grep -qx tcp-service /tmp/tcp-service-response || fail "tcpsvd did not run its service"
kill "$tcpsvd_pid" 2>/dev/null || :
wait "$tcpsvd_pid" 2>/dev/null || :

udpsvd 127.0.0.1 18082 /bin/echo udp-service &
udpsvd_pid=$!
wait_for_socket udp 46A2 07 "$udpsvd_pid" udpsvd
printf '%s\n' request | nc -u -w 1 127.0.0.1 18082 >/tmp/udp-service-response ||
  fail "nc failed to connect to udpsvd"
grep -qx udp-service /tmp/udp-service-response || fail "udpsvd did not run its service"
kill "$udpsvd_pid" 2>/dev/null || :
wait "$udpsvd_pid" 2>/dev/null || :

# A CLONE_VM child that dies must not take the parent's exit with it. wget's
# openssl helper fails to exec here, and the internal TLS fallback then fails
# to connect: both must report an ordinary failure instead of trapping in exit.
wget -Y off -q -O /dev/null https://127.0.0.1:18084/ 2>/dev/null
wget_rc=$?
[ "$wget_rc" -eq 1 ] || fail "HTTPS wget to a closed port returned $wget_rc instead of 1"
/bin/busybox time /nonexistent 2>/dev/null
time_rc=$?
[ "$time_rc" -eq 127 ] || fail "time of a missing program returned $time_rc instead of 127"
