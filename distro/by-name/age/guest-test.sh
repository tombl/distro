#!/bin/busybox sh

check_version age --version
check_version age-keygen -version
printf 'secret payload\n' >plain || fail "writing plaintext"
age-keygen -o key || fail "generating key"
age-keygen -y key >recipient || fail "extracting recipient"
age -R recipient -o encrypted plain || fail "encrypting"
age -d -i key -o decrypted encrypted || fail "decrypting"
cmp plain decrypted || fail "round trip changed the payload"
