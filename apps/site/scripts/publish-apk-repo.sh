#!/usr/bin/env -S nix develop .#ci --command bash
# shellcheck shell=bash
# Publish the Nix-built index with a CI signature. The key never enters the
# Nix store. The offline publication check passes a small fixture repository.
set -euo pipefail

repo=${1:-$(nix build --no-link --print-out-paths .#site.repository)}
# The number goes up when older kernels can't run the new packages: a system
# upgrades apk before its kernel, which would leave it without a working apk.
# What older numbers hold stays as it is, for the systems that use it.
remote="r2:${R2_BUCKET:?set R2_BUCKET to the R2 bucket name}/apk/2/wasm32"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
printf '%s' "${APK_SIGNING_KEY:?set APK_SIGNING_KEY to the base64 signing key}" | base64 -d >"$work/site.key"
install -m 600 "$repo/wasm32/Packages.adb" "$work/Packages.adb"
apk --allow-untrusted adbsign --sign-key "$work/site.key" "$work/Packages.adb"

# Append only. A guest may still need any URL from a previous index.
rclone copy "$repo/wasm32" "$remote" \
  --include '*.apk' --max-depth 1 --checksum --immutable \
  --header-upload 'Cache-Control: public, max-age=31536000, immutable'

# Publish the only mutable object last, once every package is available.
rclone copyto "$work/Packages.adb" "$remote/Packages.adb" --ignore-times \
  --header-upload 'Cache-Control: no-cache'
