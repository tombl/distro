#!/usr/bin/env bash
# lists every file in our packages' sources that names sigaltstack
cd /home/user/workspace/repo
for p in $(ls distro/by-name); do
  s=$(timeout 120 nix build --no-link --print-out-paths .#$p.src 2>/tmp/scan-err) || { echo "NOSRC $p: $(grep -a error /tmp/scan-err | head -1)"; continue; }
  s=$(echo "$s" | head -1)
  if [ -d "$s" ]; then d=$s; else d=/tmp/altsrc/$p; mkdir -p $d; [ -n "$(ls -A $d)" ] || tar xf "$s" -C $d 2>/dev/null || { echo "NOTAR $p $s"; continue; }; fi
  hits=$(grep -rIlE 'sigaltstack' "$d" 2>/dev/null | sed "s#^$d/##" | tr '\n' ' ')
  echo "$p: ${hits:-none}"
done
