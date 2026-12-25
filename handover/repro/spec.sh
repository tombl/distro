#!/bin/sh
# usage: spec.sh <engine> <spec> [playwright args]: one browser spec from the checkout, against the checkout's dist and Nix-built images
cd /home/user/workspace/repo; e=$1; shift
exec nix develop .#checks.x86_64-linux.browser-tests-check-$e -c pnpm --filter=@lowland/browser-tests test --project=$e --reporter=line "$@"
