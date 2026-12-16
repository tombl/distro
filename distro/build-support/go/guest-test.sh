#!/bin/busybox sh

program='@pname@'

fail() {
  printf '%s guest failure: %s\n' "$program" "$*"
  echo "::vm-test::fail"
  while :; do :; done
}

export PATH=/bin:/sbin:/usr/bin:/usr/sbin
export HOME=/tmp/home
mount -t devtmpfs devtmpfs /dev || fail "mounting devtmpfs"
mount -t proc proc /proc || fail "mounting proc"
/vm-test-setup-dev-fd || fail "creating /dev/fd links"
mkdir -p "$HOME" || fail "creating HOME"
cd /tmp || fail "changing to /tmp"

check_version() {
  version=$("$@" 2>&1) || fail "$* failed: $version"
  printf '%s\n' "$version"
  case " $version " in
  *' @version@ '* | *' v@version@ '*) ;;
  *) fail "$* did not report @version@" ;;
  esac
}

@test@

echo "::vm-test::pass"
while :; do :; done
