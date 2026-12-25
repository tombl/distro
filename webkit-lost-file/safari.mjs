// node safari.mjs SECONDS QUERY...   on a Mac after `sudo safaridriver --enable`
// Loads /page again and again in real Safari through safaridriver and counts what happens.
import { spawn } from "node:child_process";
import { server } from "./server.mjs";
const [, , seconds, ...queries] = process.argv;
const port = 4444 + (process.pid % 1000);
const driver = spawn("safaridriver", ["-p", String(port)], { stdio: "inherit" });
await new Promise((resolve) => setTimeout(resolve, 2000));
async function call(method, path, body) {
  const response = await fetch(`http://localhost:${port}${path}`, { method, body: body && JSON.stringify(body) });
  const { value } = await response.json();
  if (value?.error) throw new Error(`${value.error}: ${value.message}`);
  return value;
}
const run = (session, script) => call("POST", `${session}/execute/sync`, { script, args: [] });
for (const query of queries) {
  // A new port for each query, so that each starts without a service worker.
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://localhost:${server.address().port}`;
  const count = { loads: 0, ok: 0, hung: 0, error: 0 };
  const notes = {};
  const { sessionId, capabilities } = await call("POST", "/session", { capabilities: { alwaysMatch: { browserName: "safari", timeouts: { pageLoad: 20000 } } } });
  const session = `/session/${sessionId}`;
  try {
    await call("POST", `${session}/url`, { url: `${base}/?manual&${query}` });
    for (let t = 0; (await run(session, "return document.title")) !== "ready"; t++) {
      if (t > 100) throw new Error("setup did not finish: " + (await run(session, "return document.body.textContent")));
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const end = Date.now() + Number(seconds) * 1000;
    while (Date.now() < end) {
      count.loads++;
      try {
        await call("POST", `${session}/url`, { url: `${base}/page` });
        const text = await run(session, "return document.body.textContent.slice(0, 200)");
        if (text.startsWith("stored page")) count.ok++;
        else { count.error++; const m = "page shows: " + text.replace(/\s+/g, " ").trim(); notes[m] = (notes[m] ?? 0) + 1; }
      } catch (error) {
        count[/timeout/.test(error.message) ? "hung" : "error"]++;
        notes[error.message] = (notes[error.message] ?? 0) + 1;
      }
      await call("POST", `${session}/url`, { url: `${base}/?manual&n=1` });
    }
  } catch (error) { notes["stopped: " + error.message] = 1; }
  await call("DELETE", session).catch(() => {});
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  console.log(JSON.stringify({ query, safari: capabilities.browserVersion, build: capabilities["safari:platformBuildVersion"], ...count, notes }));
}
driver.kill();
process.exit();
