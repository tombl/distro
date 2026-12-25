#!/bin/busybox sh
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
mount -t devtmpfs devtmpfs /dev; mount -t proc proc /proc; mount -t tmpfs tmpfs /tmp
/vm-test-setup-dev-fd
now() { date +%s%N; }
[ -x /bin/true ] || { echo "vm test guest failure: no true"; exit 1; }
run() {
  name=$1; shift
  for i in 1 2 3; do
    a=$(now); "$@" >/dev/null || { echo "vm test guest failure: $name"; exit 1; }; b=$(now)
    echo "SPEED $name $(((b - a) / 1000))"
  done
}
awk 'BEGIN{srand(7); for(i=0;i<200000;i++) printf "%d line %d some words here\n", rand()*1000000, i}' >/tmp/t
spawn_ash() { busybox sh -c 'i=0; while [ $i -lt 50 ]; do /bin/true || exit 1; i=$((i+1)); done'; }
spawn_bash() { bash -c 'for ((i=0;i<50;i++)); do /bin/true || exit 1; done'; }
run ash-50-commands spawn_ash
run bash-50-commands spawn_bash
run bash-loop bash -c 'for ((i=0;i<300000;i++)); do :; done'
run sort sort /tmp/t
run grep grep -c 'line .*9 some' /tmp/t
run gawk gawk '{s+=$1; a[$3%1000]++} END{print s}' /tmp/t
run sha256 sha256sum /tmp/t
run gzip busybox gzip -c /tmp/t
run python-start python3 -c pass
run python-loop python3 -c 'x=0
for i in range(2000000): x+=i*i%7
d={str(i):[i] for i in range(200000)}'
exit 0
