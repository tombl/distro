# run.sh KIND: one install in the guest, into its own memory, and what became of the lockfile
k=$1; cp -r /t/$k /root/$k; cd /root/$k; s=$(cut -d. -f1 /proc/uptime); before=$(sha256sum package-lock.json pnpm-lock.yaml 2>/dev/null)
case $k in npm-mac) npm ci --no-audit --no-fund --loglevel=error;; npm-fresh) npm install --no-audit --no-fund --loglevel=error;; pnpm-mac) node /pnpm/bin/pnpm.mjs install --frozen-lockfile;; pnpm-fresh) node /pnpm/bin/pnpm.mjs install;; esac > o 2>&1; echo "== $k exit $? in $(( $(cut -d. -f1 /proc/uptime) - s )) s"; tail -${2:-4} o
echo "before: $before"; echo "after:  $(sha256sum package-lock.json pnpm-lock.yaml 2>/dev/null)"
echo "installed for platforms: $(find node_modules/ node_modules/.pnpm/node_modules -maxdepth 3 -name package.json 2>/dev/null | xargs grep -lE '"cpu"' | sed 's|.*node_modules/||; s|/package.json||' | tr '\n' ' ')"
cp package-lock.json pnpm-lock.yaml /t/$k.out/ 2>/dev/null
node -e 'console.log("lightningcss:",String(require("lightningcss").transform({filename:"a",code:Buffer.from("a{color:#ff0000}"),minify:true}).code))' 2>&1 | grep -E "lightningcss|rror"
