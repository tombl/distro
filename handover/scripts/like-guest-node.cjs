// Take away what the guest's Node is built without: Intl, WebAssembly and the
// inspector. Preload with NODE_OPTIONS=--require so child processes get it too.
delete globalThis.WebAssembly;
delete globalThis.Intl;
const Module = require("node:module");
const load = Module._load;
Module._load = function (id, ...rest) {
  if (id === "inspector" || id === "node:inspector" || id === "inspector/promises" || id === "node:inspector/promises") {
    const e = new Error("Inspector is not available"); e.code = "ERR_INSPECTOR_NOT_AVAILABLE"; throw e;
  }
  return load.call(this, id, ...rest);
};
