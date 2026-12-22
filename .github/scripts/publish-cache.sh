#!/usr/bin/env bash
set -euo pipefail

# Add a run's results to the published build cache.
#
# Usage: publish-cache.sh STORE LISTS REMOTE
#
# STORE and LISTS are the directories `packages.ts` wrote, and REMOTE is an
# rclone path.

store="$1"
lists="$2"
remote="$3"

copy() {
  rclone copy "$store/$1" "$remote/$1" --files-from-raw "$lists/$1" \
    --no-traverse --transfers 32 --checkers 32 "${@:2}"
}

# An object's name is its hash, so one that exists is already right. Upload
# them all before the refs that lead to them.
copy objects --ignore-existing --header-upload 'Cache-Control: public, max-age=31536000, immutable'
copy refs --checksum --header-upload 'Cache-Control: no-cache'
# Last: this is what keeps the rest from being collected as garbage.
commit="$(jq --exit-status --raw-output '.commit | select(length > 0)' "$lists/manifest.json")"
rclone copyto "$lists/manifest.json" "$remote/manifests/$commit.json" \
  --ignore-times --header-upload 'Cache-Control: no-cache'
