#!/usr/bin/env bash
set -euo pipefail

# Publish a package repository whose index is already signed.
#
# Usage: publish-packages.sh REPOSITORY REMOTE
#
# REPOSITORY is what scripts/apk-repository.ts wrote and scripts/apk-sign.ts
# signed, and REMOTE is an rclone path.

repository="$1/wasm32"
remote="$2/wasm32"

# Append only. A guest may still need any URL from a previous index.
rclone copy "$repository" "$remote" \
  --include '*.apk' --max-depth 1 --checksum --immutable \
  --header-upload 'Cache-Control: public, max-age=31536000, immutable'

# Publish the only mutable object last, once every package is available.
rclone copyto "$repository/Packages.adb" "$remote/Packages.adb" --ignore-times \
  --header-upload 'Cache-Control: no-cache'
