// Notes the addons that every process and worker loads.
const load = process.dlopen; process.dlopen = function (m, file, ...a) { const r = load.call(this, m, file, ...a); require("node:fs").appendFileSync("/tmp/addons", file + "\n"); return r; };
