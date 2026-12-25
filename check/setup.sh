#!/bin/sh -e
# Gets the kernel, the agent and the compiler: from Nix, or without it from a CI run of this branch.
# Needs Node 26, and without Nix also gh, signed in, and zstd.
cd "$(dirname "$0")/.."
if command -v nix >/dev/null; then
  nix run --accept-flake-config .#artifacts
  export NIX_CONFIG="accept-flake-config = true"
  node scripts/seed.ts
else
  for run in $(gh run list -R tombl/distro --branch packages/recipes --limit 10 --json databaseId --jq '.[].databaseId'); do
    rm -rf check/seed
    gh run download "$run" -R tombl/distro -n store-seed -D check/seed && break
  done
  tar --zstd -xf check/seed/store.tar.zst
fi
# Fails if the compiler isn't the one that the recipes ask for.
node scripts/build-packages.ts ca-certificates
