# (Re)starts the software WebGL browser
pkill -9 -x chrome; export AGENT_BROWSER_SESSION=gl; agent-browser close >/dev/null 2>&1
agent-browser --args "--enable-unsafe-swiftshader,--use-angle=swiftshader,--ignore-gpu-blocklist" open about:blank >/dev/null; agent-browser set viewport 1280 ${H:-800} 1 >/dev/null
