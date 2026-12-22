#!/usr/bin/env bash
set -euo pipefail

# Add a run's results to the published build cache.
#
# Usage: publish-cache.sh STORE MANIFEST SEED REMOTE
#
# STORE and MANIFEST are what `packages.ts collect` wrote, SEED is the build
# seed, and REMOTE is an rclone path. Never run this beside another one or
# beside collect-cache-garbage.sh.

store="$1"
manifest="$2"
seed="$3"
remote="$4"

immutable='Cache-Control: public, max-age=31536000, immutable'
seed_hash="$(sha256sum "$seed" | cut -d ' ' -f 1)"
commit="$(jq --exit-status --raw-output '.commit | select(length > 0)' "$manifest")"

# An object's name is its hash, so one that exists is already right. Upload
# them all before the refs that lead to them.
rclone copy "$store/objects" "$remote/objects" \
  --ignore-existing --no-traverse --transfers 32 --checkers 32 --header-upload "$immutable"
rclone copyto "$seed" "$remote/objects/$seed_hash" \
  --ignore-existing --header-upload "$immutable"
rclone copy "$store/refs" "$remote/refs" \
  --checksum --no-traverse --transfers 32 --checkers 32 --header-upload 'Cache-Control: no-cache'
# Last: this is what keeps the rest from being collected as garbage.
rclone copyto "$manifest" "$remote/manifests/$commit.json" \
  --ignore-times --header-upload 'Cache-Control: no-cache'
