#!/usr/bin/env bash
set -euo pipefail

# Delete Actions cache entries nothing will restore again: all but the newest
# of each kind on a branch or pull request, and everything a closed pull
# request left. Runs in progress may still use the entry before main's newest. GitHub's own eviction would drop useful entries first when
# many superseded ones have filled the repository's 10 GB.

entries="$(gh cache list --limit 10000 --json id,key,ref,createdAt)"
open="$(gh pr list --state open --limit 1000 --json number --jq 'map(.number)')"

# A key ends in "-<run id>-<attempt>", and a pull request's results also have
# a digest before that. What is left names the kind of entry.
stale="$(jq --raw-output --argjson open "$open" '
  map(select(.key | test("^(scratch|store|partial)-")))
  | map(. + {
      kind: (.key
        | sub("-[0-9]+-[0-9]+$"; "")
        | sub("^(?<of>store-(pr-[0-9]+|main))-[0-9a-f]{16}$"; .of)),
      pull: ((.ref | capture("^refs/pull/(?<number>[0-9]+)/").number | tonumber) // null)
    })
  | group_by([.ref, .kind])
  | map(sort_by(.createdAt) | reverse)
  | map(
      if .[0].kind == "store-main" then .[2:]
      elif .[0].pull == null or (.[0].pull | IN($open[])) then .[1:]
      else . end)
  | flatten | .[] | "\(.id)\t\(.ref)\t\(.key)"
' <<<"$entries")"

count=0
while IFS=$'\t' read -r id ref key; do
  [ -n "$id" ] || continue
  echo "Deleting $key of $ref"
  gh cache delete "$id"
  count=$((count + 1))
done <<<"$stale"
echo "Deleted $count of $(jq length <<<"$entries") entries"
