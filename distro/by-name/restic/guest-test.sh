#!/bin/busybox sh

check_version restic version
export RESTIC_PASSWORD=testing RESTIC_REPOSITORY=/tmp/repo
mkdir original || fail "creating input directory"
printf 'recover this file\n' >original/data || fail "writing data"
restic init || fail "initializing repository"
restic backup /tmp/original || fail "backing up"
restic restore latest --target /tmp/recovered || fail "restoring"
cmp original/data recovered/tmp/original/data || fail "restored data changed"
