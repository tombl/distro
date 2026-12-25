#!/usr/bin/env bash
# Two scratch distro checkouts at distro#588's head: "maps" with the new musl, "base" with the pinned one.
# Both get the same extra guest programs in basic-init (never committed).
set -e
R=/home/user/workspace/repo; N=/home/user/workspace/distro-maps; B=/home/user/workspace/distro-base; H=131245c993ceb5489ba58f05f16fcbbdd72ab261
for d in $N $B; do [ -d $d ] || git -C $R worktree add -q --detach $d $H; git -C $d checkout -qf $H; git -C $d clean -fdq
  cp $R/.amp/in/orb-backup/maps/*.c $d/distro/by-name/basic-init/tests/
  python3 - $d/distro/by-name/basic-init/package.nix <<'P'
import sys; p=sys.argv[1]; s=open(p).read(); a='      malloc = installedCheck { name = "malloc"; };\n'; assert s.count(a)==1
s=s.replace(a,a+'      maps-bench = installedCheck { name = "maps-bench"; cpus = 4; };\n      maps-stress = installedCheck { name = "maps-stress"; cpus = 4; };\n'); open(p,'w').write(s)
P
done
rm -rf $N/distro/by-name/musl/src; mkdir $N/distro/by-name/musl/src
git -C /home/user/workspace/musl-maps archive "$(git -C /home/user/workspace/musl-maps write-tree)" | tar x -C $N/distro/by-name/musl/src
python3 - $N/distro/by-name/musl/package.nix <<'P'
import sys,re; p=sys.argv[1]; s=open(p).read(); s,n=re.subn(r'src \? pkgs\.fetchFromGitHub \{.*?\n  \},','src ? ./src,',s,flags=re.S); assert n==1; open(p,'w').write(s)
P
git -C $N add -A -f; git -C $B add -A
