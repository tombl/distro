# one.sh PACKAGE SCRIPT-OR-PROGRAM: installs it in the guest, then loads it
d=/tmp/$$; mkdir -p $d && cd $d && echo '{"name":"t","private":true}' > package.json; s=$(cut -d. -f1 /proc/uptime)
npm install --no-audit --no-fund --fetch-retries=1 --loglevel=error "$1" > o 2>&1; c=$?
echo "### $1  install exit $c"; [ $c = 0 ] || grep -iE "error|unsupported" o | grep -vE "npm error (code|path|command)" | cut -c1-170 | head -3
echo "  platform packages: $(find node_modules -maxdepth 3 -name package.json 2>/dev/null | xargs grep -lE '"cpu"' 2>/dev/null | sed 's|node_modules/||; s|/package.json||' | tr '\n' ' ')"
case $2 in *.cjs) cp /t/x/$2 . ; f=$2;; *) f=node_modules/$2;; esac
[ -e $f ] || [ $c != 0 ] || echo "  no $f"
[ -e $f ] && { timeout 40 node -r /t/trace.cjs $f $3 > o 2>&1; echo "  load exit $?"; grep MISS o | sort -u | head -8; grep -vE "MISS|^ +at |^$" o | cut -c1-190 | grep -iE "error|unsupported|not|ok|version|[0-9]\.[0-9]" | head -4; }
echo "  $(( $(cut -d. -f1 /proc/uptime) - s )) s"; rm -rf $d
