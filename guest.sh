#!/bin/bash
# REPO=~/distro guest.sh ENGINE SCRIPT ZIG.tar [SOURCES.tar]: run a script in a guest, with a Zig package.
# ENGINE is node, chromium, firefox or webkit. CPUS and SECONDS_LIMIT are optional.
here=$(cd "$(dirname "$0")" && pwd); . "$here/browser/env"
args=(--argstr script "$(realpath "$2")" --argstr zig "$(realpath "$3")"); [ -z "$4" ] || args+=(--argstr sources "$(realpath "$4")")
disk=$(nix build --impure -f "$here/browser/dev.nix" "${args[@]}" --print-out-paths --no-link) || exit
[ "$1" = node ] || exec "$NODE" "$here/browser/run.mjs" "$1" ${CPUS:-2} ${SECONDS_LIMIT:-300} "$disk"
image=$(mktemp /tmp/guest.XXXX.img); trap 'rm "$image"' EXIT; cp --sparse=always "$disk" "$image"; chmod u+w "$image"
"$NODE" "$RUNNER/run-test.ts" --cpus ${CPUS:-2} --timeout ${SECONDS_LIMIT:-300} "$INITRAMFS" "$image"
