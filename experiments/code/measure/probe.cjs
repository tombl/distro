// Loaded first by every Node in the guest: when it started, and when it listens.
const { appendFileSync } = require("node:fs");
const { flushCompileCache } = require("node:module");
const { Server } = require("node:net");
const { performance } = require("node:perf_hooks");
const name = (process.argv[1] ?? "").split("/").pop();
const write = (event, at = Date.now()) =>
  appendFileSync("/tmp/marks", JSON.stringify([name, process.pid, event, Math.round(at)]) + "\n");
write("start", performance.timeOrigin);
write("preload");
const { listen } = Server.prototype;
Server.prototype.listen = function (...args) {
  this.once("listening", () => write("listening"));
  return listen.apply(this, args);
};
process.on("exit", () => write("exit"));
process.on("SIGUSR2", () => {
  flushCompileCache();
  write("flushed");
});
