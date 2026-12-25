#!/bin/bash
# bcheck.sh <linux rev>...: the distro's Chromium suite on #613's host code, with each kernel pinned in turn
cd /home/user/workspace/distro-check || exit 1
for rev in "$@"; do
  git checkout -q -- .
  h=$(nix flake prefetch --json github:tombl/linux/$rev 2>/dev/null | jq -r .hash)
  sed -i "s|rev = \"be70ec[0-9a-f]*\"|rev = \"$rev\"|; s|hash = \"sha256-/LvqUlbt[^\"]*\"|hash = \"$h\"|" distro/by-name/linux/package.nix
  echo "######## $rev $h $(git diff --shortstat)"
  nix build .#checks.x86_64-linux.browser-tests-check-chromium -L > /tmp/bcheck-${rev:0:7}.log 2>&1; echo "chromium exit $? $(grep -oE '[0-9]+ (passed|failed|flaky|skipped)' /tmp/bcheck-${rev:0:7}.log | tr '\n' ' ')"
done
git checkout -q -- .
echo BCHECK DONE
