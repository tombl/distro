cd /root; mkdir app; cd app; tar xzf /v/copied.tgz; M=node_modules/.package-map.json; ls -la $M
NODE_OPTIONS="$NODE_OPTIONS --experimental-package-map=$PWD/$M" node node_modules/vite/bin/vite.js build 2>&1 | tail -8 | cut -c1-300
