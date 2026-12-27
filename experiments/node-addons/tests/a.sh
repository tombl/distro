# npm audit with and without the hook, then an install without a registry from npm's cache
cd /root; mkdir app; cd app; tar xzf /t/app.tgz; H=$NODE_OPTIONS
npm ci --no-audit --no-fund --loglevel=error 2>&1 | tail -3
NODE_OPTIONS= npm audit --json >/tmp/a1 2>/tmp/e1; echo "audit without: $?"; npm audit --json >/tmp/a2 2>/tmp/e2; echo "audit with: $?"; cmp /tmp/a1 /tmp/a2 && echo same; head -c 500 /tmp/a2; head -5 /tmp/e2
npm audit signatures 2>&1 | tail -4
rm -rf node_modules; npm ci --offline --no-audit --no-fund --loglevel=error 2>&1 | tail -3; echo "offline ci: $?"
npm ci --registry=http://127.0.0.1:9 --offline --no-audit --no-fund --loglevel=error 2>&1 | tail -3
node_modules/.bin/vite build 2>&1 | tail -5; sha256sum package-lock.json | cut -c1-12
