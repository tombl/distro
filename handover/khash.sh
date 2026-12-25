# usage: khash.sh <commit>: adds the kernel's GitHub archive tree to the store as fetchFromGitHub would, prints path and hash
d=$(mktemp -d); git -C /home/user/workspace/repos/linux archive $1 | tar x -C $d
p=$(nix store add --name source --hash-algo sha256 --mode nar $d 2>/dev/null || nix-store --add-fixed --recursive sha256 $d); echo $p; nix hash path --type sha256 $d 2>/dev/null || nix hash path $d; rm -rf $d
