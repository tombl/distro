#!/usr/bin/env bash
set -euo pipefail

# Delete what no recent run on main and no release uses from the published
# build cache. packages/lowland/ci/gc.ts has the rules.
#
# Usage: collect-cache-garbage.sh REMOTE CACHE_URL [--dry-run]
#
# REMOTE is the rclone path of what CACHE_URL serves. Run it in a checkout
# with every tag, and never beside publish-cache.sh.

remote="$1"
cache="$2"
dry_run=("${@:3}")

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

for kind in refs objects manifests; do
  rclone lsf --files-only --format tp --use-server-modtime "$remote/$kind" >"$work/$kind"
done

releases=()
for tag in $(git tag --list 'v*'); do
  releases+=("$(git rev-parse "$tag^{commit}")")
done

node packages/lowland/ci/gc.ts "$work" "$cache" "${releases[@]}"

# Refs go before the objects they lead to.
for kind in manifests refs objects; do
  [ -s "$work/$kind.delete" ] || continue
  rclone delete "$remote/$kind" --files-from-raw "$work/$kind.delete" \
    --no-traverse --checkers 32 "${dry_run[@]}"
done
