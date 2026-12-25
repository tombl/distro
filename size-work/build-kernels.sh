#!/usr/bin/env bash
# build-kernels.sh branch... : build each local kernel branch with the distro recipe into /tmp/k/<name>/vmlinux.wasm
# CONFIG=1 also keeps the .config. Deletes the 1.6 GB source copy after each build.
set -u
R=/home/user/workspace/repo; D=${DISTRO:-$R/.amp/in/wt-distro}; L=$R/.amp/in/wt-linux
mkdir -p /tmp/k
for b in "$@"; do
  n=${b//\//-}; s=/tmp/ksrc/$n/linux; rm -rf /tmp/ksrc/$n; mkdir -p $s /tmp/k/$n
  git -C $L archive $b | tar x -C $s
  t=$(date +%s)
  if o=$(nix build --impure -L --no-link --print-out-paths --expr "let d = builtins.getFlake \"git+file://$D\"; in (d.legacyPackages.x86_64-linux.linux.override { src = builtins.path { path = $s; name = \"linux-src\"; }; }).overrideAttrs (o: { buildPhase = builtins.replaceStrings [ \"cp vmlinux.wasm \$out/\" ] [ \"cp vmlinux.wasm .config \$out/\" ] o.buildPhase; })" 2>/tmp/k/$n.log); then
    cp -L $o/vmlinux.wasm /tmp/k/$n/; cp -L $o/.config /tmp/k/$n/config 2>/dev/null; chmod -R u+w /tmp/k/$n
    echo "$n ok $(( $(date +%s)-t ))s $(stat -Lc %s /tmp/k/$n/vmlinux.wasm)"
    d=$(nix-store -q --deriver $o); p=$(nix-store -q --references $d | grep -- -linux-src); nix-store --delete $o $d $p >/dev/null 2>&1
  else echo "$n FAIL $(tail -5 /tmp/k/$n.log)"; fi
  rm -rf /tmp/ksrc/$n
done
