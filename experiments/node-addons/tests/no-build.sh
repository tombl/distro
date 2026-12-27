# In a project with only rolldown 1.5.0, whose WASI build npm installed, and builds here for 1.6.0 alone.
ls /usr/lib/node/@rolldown/*; node -p '"WebAssembly: " + typeof WebAssembly'
node node_modules/rolldown/bin/cli.mjs a.js -d out > /tmp/o 2>&1; echo "with the hook: exit $?"; cut -c1-300 /tmp/o | head -${L:-14}; cat out/a.js 2>/dev/null | head -8
NODE_OPTIONS= node node_modules/rolldown/bin/cli.mjs a.js -d out2 > /tmp/o 2>&1; echo "without: exit $?"; cut -c1-200 /tmp/o | head -5
