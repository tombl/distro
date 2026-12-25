#!/usr/bin/env bash
# Exercise the production publisher against rclone's local backend. The key
# exists only in the build sandbox. No key or repository goes into the output.
set -euo pipefail

publisher=$1
repo=$2
export RCLONE_CONFIG=/dev/null RCLONE_CONFIG_R2_TYPE=local R2_BUCKET="$PWD/bucket"
arch="$R2_BUCKET/apk/2/wasm32"
mkdir keys client
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out site.key 2>/dev/null
openssl pkey -in site.key -pubout -out keys/site.rsa.pub
APK_SIGNING_KEY=$(base64 -w0 site.key)
export APK_SIGNING_KEY

publish() {
  bash "$publisher" "$repo"
}

# Bootstrap an empty bucket, then use an ordinary client that only trusts the
# matching public key. The fixture's post-install script runs in the VM check.
publish
apk --root "$PWD/client" --initdb --usermode --keys-dir "$PWD/keys" \
  --arch wasm32 --repository "$arch/Packages.adb" --no-network --no-scripts \
  add apk-script-test
test -f client/share/apk-script-test/payload

# Publishing a new index leaves packages from older indexes in place.
printf 'previous build' >"$arch/previous-1-r0.1234567890abcdef.apk"
publish
grep -Fxq 'previous build' "$arch/previous-1-r0.1234567890abcdef.apk"

# A same-size conflict at a hashed URL must leave the live index untouched.
files=("$arch"/apk-script-test-1-r0.*.apk)
printf 'previous index' >"$arch/Packages.adb"
printf damaged | dd of="${files[0]}" conv=notrunc status=none
if publish; then
  echo "Publisher overwrote an immutable package" >&2
  exit 1
fi
test "$(head -c7 "${files[0]}")" = damaged
grep -Fxq 'previous index' "$arch/Packages.adb"
