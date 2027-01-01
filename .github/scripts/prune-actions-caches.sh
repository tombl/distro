#!/usr/bin/env bash
set -euo pipefail

# Delete Actions cache entries nothing will restore again: all but the newest
# of each kind on a branch or pull request, and everything a closed pull
# request left. GitHub's own eviction would drop useful entries first when many
# superseded ones have filled the repository's 10 GB.
#
#   prune-actions-caches.sh [--dry-run]

[ "${1:-}" = "" ] || [ "$1" = --dry-run ] || {
  echo "usage: $0 [--dry-run]" >&2
  exit 1
}

entries="$(gh cache list --limit 10000 --json id,key,ref,createdAt,sizeInBytes)"
open="$(gh pr list --state open --limit 1000 --json number --jq 'map(.number)')"

# A key ends in "-<run id>-<attempt>". What is left names the kind of entry.
stale="$(jq --raw-output --argjson open "$open" '
  map(select(.key | startswith("scratch-")))
  | map(. + {
      kind: (.key | sub("-[0-9]+-[0-9]+$"; "")),
      pull: ((.ref | capture("^refs/pull/(?<number>[0-9]+)/").number | tonumber) // null),
      age: (now - (.createdAt | sub("[.][0-9]+"; "") | fromdate))
    })
  | group_by([.ref, .kind])
  | map(sort_by(.age))
  | map(
      if .[0].pull == null or (.[0].pull | IN($open[])) then .[1:]
      else . end)
  | flatten | .[] | "\(.id)\t\(.sizeInBytes / 1e6 | ceil) MB\t\(.ref)\t\(.key)"
' <<<"$entries")"

count=0
while IFS=$'\t' read -r id size ref key; do
  [ -n "$id" ] || continue
  if [ "${1:-}" = --dry-run ]; then
    echo "Would delete $key of $ref ($size)"
  else
    echo "Deleting $key of $ref ($size)"
    # GitHub may have evicted it since.
    error="$(gh cache delete "$id" 2>&1)" || case "$error" in
    *"Could not find a cache"*) ;;
    *)
      echo "$error" >&2
      exit 1
      ;;
    esac
  fi
  count=$((count + 1))
done <<<"$stale"
echo "$count of $(jq length <<<"$entries") entries are stale"
