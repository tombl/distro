#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Regenerates patches/ and src/ from a checkout of Node.
# usage: update.sh <checkout> <release's commit> [branch]
#
# Each commit since the release is a topic, whose subject starts with its name
# ("uv: start processes without fork()"). What it changes in the release's
# files becomes patches/NN-<topic>.patch, and files that the release doesn't
# have go to src/, at their path in Node's tree.
set -euo pipefail
cd "$(dirname "$0")"
node() { git -C "$checkout" "$@"; }
checkout=$1 base=$2 tip=${3:-HEAD}

rm -rf patches src
mkdir patches
n=0
for commit in $(node rev-list --reverse "$base..$tip"); do
  topic=$(node log -1 --format=%s "$commit")
  mapfile -t files < <(node diff --name-only "$commit^" "$commit" | while read -r file; do
    if node cat-file -e "$base:$file" 2>/dev/null; then echo "$file"; fi
  done)
  if [ ${#files[@]} = 0 ]; then continue; fi
  n=$((n + 1))
  {
    node log -1 --format=%B "$commit"
    node -c core.abbrev=12 diff --no-ext-diff "$commit^" "$commit" -- "${files[@]}"
  } >"patches/$(printf %02d $n)-${topic%%:*}.patch"
done
node diff --diff-filter=A --name-only "$base" "$tip" | while read -r file; do
  mkdir -p "src/$(dirname "$file")"
  node show "$tip:$file" >"src/$file"
done
