#!/usr/bin/env bash
# missing-tool.sh name branch : build a kernel with CONFIG_WASM_OPT=y forced on and no wasm-opt on the path.
# Shows what Kconfig does with the option. Log: /tmp/k/missing-<name>.log
set -u
R=/home/user/workspace/repo; D=$R/.amp/in/wt-distro; L=$R/.amp/in/wt-linux
n=$1; s=/tmp/ksrc/missing-$n/linux; rm -rf /tmp/ksrc/missing-$n; mkdir -p $s
git -C $L archive $2 | tar x -C $s
nix build --impure -L --no-link --print-out-paths --expr "
let d = builtins.getFlake \"git+file://$D\"; in
(d.legacyPackages.x86_64-linux.linux.override { src = builtins.path { path = $s; name = \"linux-src\"; }; }).overrideAttrs (o: {
  nativeBuildInputs = builtins.filter (p: (p.pname or \"\") != \"binaryen\") o.nativeBuildInputs;
  buildPhase = builtins.replaceStrings [ \"make vmlinux.wasm\" ] [ ''
    echo \"@@ wasm-opt on path: \$(command -v wasm-opt || echo none)\"
    echo \"@@ after defconfig: \$(grep WASM_OPT .config || echo absent)\"
    cp .config saved.config
    bash scripts/config --enable WASM_OPT
    echo \"@@ requested: \$(grep WASM_OPT .config)\"
    cp .config forced.config
    KCONFIG_WARN_CHANGED_INPUT=1 KCONFIG_WERROR=1 make olddefconfig 2>&1 | sed 's/^/@@ werror: /' || true
    cp forced.config .config
    make olddefconfig 2>&1 | sed 's/^/@@ olddefconfig: /'
    echo \"@@ finished .config: \$(grep WASM_OPT .config || echo absent)\"
    cp forced.config .config
    make vmlinux.wasm'' ] o.buildPhase;
})" >/tmp/k/missing-$n.out 2>/tmp/k/missing-$n.log
echo "exit $?" >>/tmp/k/missing-$n.log
o=$(cat /tmp/k/missing-$n.out); [ -n "$o" ] && stat -Lc '%n %s' $o/vmlinux.wasm >>/tmp/k/missing-$n.log
rm -rf /tmp/ksrc/missing-$n; echo FINISHED >>/tmp/k/missing-$n.log
