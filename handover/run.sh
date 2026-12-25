nix develop .#checks.x86_64-linux.lowland-check-tests-integration -c "$@" 2>&1 | grep -v "untrusted\|accept-flake\|dirty"
