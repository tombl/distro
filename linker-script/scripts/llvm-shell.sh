#!/usr/bin/env bash
# Runs a command with the compiler nixpkgs 22 uses for the fork, plus cmake and ninja.
exec nix shell --inputs-from /home/user/workspace/repo nixpkgs#llvmPackages_22.clang nixpkgs#cmake nixpkgs#ninja nixpkgs#python3 nixpkgs#zlib.dev -c "$@"
