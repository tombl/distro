export AGENT_BROWSER_SESSION=gui
agent-browser open http://localhost:8091/ >/dev/null; agent-browser set viewport 1280 900 1 >/dev/null; sleep 7
agent-browser mouse move 640 300; agent-browser mouse down left; agent-browser mouse up left
agent-browser keyboard type "uname -a; ls /dev/dri /dev/input"; agent-browser press Enter; sleep 2
agent-browser screenshot /home/user/workspace/repo/.amp/in/artifacts/havoc-chromium.png; agent-browser eval '({log:demo.log.slice(-500), cursor:document.querySelector("#screen").style.cursor.slice(0,50)})'
