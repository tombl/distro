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

case "$program" in
age)
  check_version age --version
  check_version age-keygen -version
  printf 'secret payload\n' >plain || fail "writing plaintext"
  age-keygen -o key || fail "generating key"
  age-keygen -y key >recipient || fail "extracting recipient"
  age -R recipient -o encrypted plain || fail "encrypting"
  age -d -i key -o decrypted encrypted || fail "decrypting"
  cmp plain decrypted || fail "round trip changed the payload"
  ;;
caddy)
  check_version caddy version
  ip link set lo up || fail "bringing up loopback"
  mkdir www || fail "creating document root"
  printf 'served by caddy\n' >www/index.html || fail "writing index"
  caddy file-server --listen 127.0.0.1:8080 --root /tmp/www >caddy.log 2>&1 &
  pid=$!
  received=false
  for _attempt in 1 2 3 4 5 6 7 8 9 10; do
    kill -0 "$pid" 2>/dev/null || break
    if wget -q -T 2 -O downloaded http://127.0.0.1:8080/; then
      received=true
      break
    fi
    sleep 1
  done
  kill "$pid" 2>/dev/null || :
  wait "$pid" 2>/dev/null || :
  [ "$received" = true ] || fail "HTTP request failed: $(cat caddy.log)"
  cmp www/index.html downloaded || fail "HTTP response mismatch: $(cat caddy.log)"
  ;;
fzf)
  check_version fzf --version
  printf 'alpha\nneedle\nomega\n' | fzf --filter=need >matches || fail "filtering"
  [ "$(cat matches)" = needle ] || fail "wrong matches"
  ;;
restic)
  check_version restic version
  export RESTIC_PASSWORD=testing RESTIC_REPOSITORY=/tmp/repo
  mkdir original || fail "creating input directory"
  printf 'recover this file\n' >original/data || fail "writing data"
  restic init || fail "initializing repository"
  restic backup /tmp/original || fail "backing up"
  restic restore latest --target /tmp/recovered || fail "restoring"
  cmp original/data recovered/tmp/original/data || fail "restored data changed"
  ;;
shfmt)
  check_version shfmt --version
  printf 'if true;then\necho   ok\nfi\n' | shfmt -i 2 >formatted || fail "formatting shell"
  printf 'if true; then\n  echo ok\nfi\n' >expected
  cmp expected formatted || fail "wrong shell formatting"
  ;;
yq)
  check_version yq --version
  printf 'answer: 41\n' >input.yml || fail "writing input"
  yq -i '.answer += 1' input.yml || fail "updating YAML"
  answer=$(yq -r '.answer' input.yml) || fail "reading YAML"
  [ "$answer" = 42 ] || fail "wrong value after update"
  ;;
*) fail "no test for @pname@" ;;
esac

echo "::vm-test::pass"
while :; do :; done
