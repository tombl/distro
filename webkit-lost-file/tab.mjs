// node tab.mjs SECONDS QUERY...   on a Mac, without remote control
// Opens the page in Safari and lets it reload itself. A tab that makes no progress for 10 seconds has lost
// a load; it is then opened again on a new port.
// RELEASE=/path/to/Release uses MiniBrowser from a WebKit build archive (webkit.org/build-archives) instead.
import { execFileSync, spawn } from "node:child_process";
import { server } from "./server.mjs";
const [, , seconds, ...queries] = process.argv;
const release = process.env.RELEASE;
const app = release ? "MiniBrowser" : "Safari";
function open(url) {
  if (!release) return execFileSync("open", ["-a", "Safari", url]);
  const env = { ...process.env, DYLD_FRAMEWORK_PATH: release, DYLD_LIBRARY_PATH: release, __XPC_DYLD_FRAMEWORK_PATH: release, __XPC_DYLD_LIBRARY_PATH: release };
  spawn(`${release}/MiniBrowser.app/Contents/MacOS/MiniBrowser`, ["--url", url], { env, stdio: "ignore" });
}
let done = 0, last = 0;
server.on("request", (request) => {
  const n = new URL(request.url, "http://localhost").searchParams.get("n");
  if (n) { done = Number(n); last = Date.now(); }
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
for (const query of queries) {
  const count = { ok: 0, stopped: 0, neverStarted: 0 };
  const runs = [];
  const end = Date.now() + Number(seconds) * 1000;
  while (Date.now() < end) {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    done = 0; last = Date.now();
    open(`http://localhost:${server.address().port}/?${query}`);
    while (Date.now() - last < 10000 && Date.now() < end) await sleep(200);
    const stopped = Date.now() - last >= 10000;
    count.ok += done;
    if (stopped) count[done ? "stopped" : "neverStarted"]++;
    runs.push(done);
    if (runs.length === 1 && stopped) try { execFileSync("screencapture", ["-x", "/tmp/stopped.png"]); } catch {}
    try { execFileSync("pkill", ["-x", app]); } catch {}
    await sleep(1500);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  console.log(JSON.stringify({ query, ...count, runs }));
}
process.exit();
