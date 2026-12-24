#!/usr/bin/env bash
set -euo pipefail

# Report whether this run's commit is still the newest one on its branch, so a
# deploy job never publishes over a newer deployment.
# Writes current=true or current=false to $GITHUB_OUTPUT.
#
# Usage: is-current.sh SHA

sha="$1"
head="$(gh api "repos/${GITHUB_REPOSITORY}/commits/${GITHUB_REF}" --jq '.sha')"

if [ "$head" = "$sha" ]; then
  echo "current=true" >>"$GITHUB_OUTPUT"
else
  echo "Skipping deploy: ${sha} is no longer the newest commit (now ${head})." >&2
  echo "current=false" >>"$GITHUB_OUTPUT"
fi
