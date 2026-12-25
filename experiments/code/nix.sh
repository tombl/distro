# build ATTRIBUTE: builds it from default.nix and prints its path. With -f, Nix
# ignores the flake's own cache, and would compile rustc.
build() {
  nix build --log-format raw --no-link --print-out-paths -j1 --cores 4 \
    --option extra-substituters https://linuxwasm.cachix.org \
    --option extra-trusted-public-keys "linuxwasm.cachix.org-1:+z2SehaESo/3sYp7afTgyXBHUkSj/Y+BokzAkWZEmeM=" \
    -f experiments/code "$1"
}
