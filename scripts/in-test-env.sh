#!/usr/bin/env bash
nix develop /home/user/workspace/repo#checks.x86_64-linux.lowland-check-tests-integration -c "$@" 2> >(grep -v -E 'ignoring untrusted|accept-flake' >&2)
