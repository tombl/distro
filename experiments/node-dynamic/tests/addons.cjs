for (const p of ["node-pty/build/Release/pty", "@vscode/spdlog/build/Release/spdlog", "@vscode/native-watchdog/build/Release/watchdog", "@parcel/watcher/build/Release/watcher", "@vscode/sqlite3/build/Release/vscode-sqlite3"])
  try { console.log(p, Object.keys(require(`./addons/${p}.node`)).join(" ")); } catch (e) { console.log(p, "FAILED", e.message); }
