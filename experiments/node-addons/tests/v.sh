cd /root; mkdir app; cd app; tar xzf /t/app.tgz; T() { s=$(cut -d' ' -f1 /proc/uptime); "$@"; c=$?; echo "@@ $N exit=$c $(awk -v s=$s '{printf "%.1f", $1-s}' /proc/uptime) s"; }
N="npm ci" T npm ci --no-audit --no-fund --loglevel=error 2>&1 | grep -E "@@|added|rror"
N="vite build" T node_modules/.bin/vite build 2>&1 | cut -c1-300 | head -${L:-25}; ls -l dist/assets 2>/dev/null; sha256sum package-lock.json | cut -c1-12; git status 2>/dev/null
