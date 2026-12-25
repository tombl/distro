#!/usr/bin/env bash
# test-kernel.sh kernel check... : run distro checks against the built image /tmp/k/<kernel>/vmlinux.wasm.
# ALL = every basic-init, kselftests, util-linux, lowland and runner check
set -u
D=${DISTRO:-/home/user/workspace/repo/.amp/in/wt-distro}
n=$1; shift; t0=$(date +%s)
cat > /tmp/k/$n.nix <<EON
let d = builtins.getFlake "git+file://$D"; lib = d.inputs.nixpkgs.lib;
    img = builtins.path { path = /tmp/k/$n/vmlinux.wasm; name = "vmlinux.wasm"; };
    s = d.legacyPackages.x86_64-linux.overrideScope (f: p: { linux = p.linux.overrideAttrs { nativeBuildInputs = [ ]; dontUnpack = true; buildPhase = "mkdir -p \$out; cp \${img} \$out/vmlinux.wasm"; }; });
    sets = [ s s.jsPackages s.apps ];
in import $D/checks.nix { inherit lib; } (lib.foldl' (a: x: a // x) {} (map (lib.filterAttrs (_: lib.isDerivation)) sets))
EON
if [ "$1" = ALL ]; then
  set -- $(nix eval --impure --json --expr "builtins.attrNames (import /tmp/k/$n.nix)" 2>/dev/null | jq -r '.[]' | grep -E '^(basic-init|kselftests|util-linux|lowland|runner)-check')
fi
ok=0; bad=()
for c in "$@"; do
  if nix build --impure -L --no-link --expr "(import /tmp/k/$n.nix).\"$c\"" >/tmp/k/test-$n-$c.log 2>&1; then ok=$((ok+1)); else bad+=("$c"); fi
done
echo "$n: $ok passed, ${#bad[@]} failed in $(( $(date +%s)-t0 ))s: ${bad[*]:-}"
