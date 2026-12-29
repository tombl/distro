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

# A key ends in "-<run id>-<attempt>", and a pull request's results also have
# a digest before that. What is left names the kind of entry.
#
# All jobs of a run restore the same entry of main's packages, and so does
# "Re-run failed jobs" later, so those stay for three days.
stale="$(jq --raw-output --argjson open "$open" '
  map(select(.key | test("^(scratch|store|partial)-")))
  | map(. + {
      kind: (.key
        | sub("-[0-9]+-[0-9]+$"; "")
        | sub("^(?<of>store-(pr-[0-9]+|main))-[0-9a-f]{16}$"; .of)),
      pull: ((.ref | capture("^refs/pull/(?<number>[0-9]+)/").number | tonumber) // null),
      age: (now - (.createdAt | sub("[.][0-9]+"; "") | fromdate))
    })
  | group_by([.ref, .kind])
  | map(sort_by(.age))
  | map(
      if .[0].kind == "store-main" then .[1:] | map(select(.age > 3 * 86400))
      elif .[0].pull == null or (.[0].pull | IN($open[])) then .[1:]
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
