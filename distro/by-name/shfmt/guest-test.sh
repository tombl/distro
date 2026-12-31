#!/bin/busybox sh

check_version shfmt --version
printf 'if true;then\necho   ok\nfi\n' | shfmt -i 2 >formatted || fail "formatting shell"
printf 'if true; then\n  echo ok\nfi\n' >expected
cmp expected formatted || fail "wrong shell formatting"
