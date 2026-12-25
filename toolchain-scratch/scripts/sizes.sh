#!/usr/bin/env bash
# Package sizes: main 9c96aed (from the cache) against distro#588 (built here).
new=/home/user/workspace/distro-588; old="github:tombl/distro/9c96aed"
for p in bash btop busybox bzip2 coreutils curl diffutils dropbear erofs-utils file findutils gawk git grep jq less lua make openssl patch python3 quickjs sed socat sqlite tar util-linux vim xz zlib zstd musl; do
  a=$(nix eval --raw "$old#$p.outPath" 2>/dev/null) || { echo "$p noattr"; continue; }
  b=$(cd $new; nix eval --raw ".#$p.outPath" 2>/dev/null)
  [ -e "$b" ] || { echo "$p new-missing"; continue; }
  [ -e "$a" ] || nix build --no-link -j0 "$old#$p" >/dev/null 2>&1
  [ -e "$a" ] || { echo "$p old-missing"; continue; }
  echo "$p $(du -sb --apparent-size $a | cut -f1) $(du -sb --apparent-size $b | cut -f1)"
done; echo SIZED
