# rebuilds everything, tinywl included, and packs it
set -e; bash .amp/in/orb-backup/build.sh; bash .amp/in/orb-backup/glprefix.sh
nix build --impure -f .amp/in/orb-backup/wlroots.nix -o /home/user/src/wlroots-gl -L >/tmp/wlr.log 2>&1 || tail -20 /tmp/wlr.log
. .amp/in/orb-backup/env.sh; packages/webgl/demo/pack-wayland.sh
