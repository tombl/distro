// Makes a harness build work on one origin:
//   node bundle.mjs EXPERIMENTS/WINDOWS/BUILD/HOST EXPERIMENTS/WINDOWS/BUILD/RELAY OUT
// OUT is static files, for serve.mjs here or any host that sends its headers.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
const [host, relay, out] = process.argv.slice(2);
rmSync(out, { recursive: true, force: true });
mkdirSync(`${out}/lowland`, { recursive: true });
for (const name of ["index.html", "blank.html", "boot.js", "client.js", "window.js", "display"])
  cpSync(`${host}/${name}`, `${out}/${name}`, { recursive: true });
for (const name of ["dist", "assets", "LICENSE"])
  cpSync(`${host}/lowland/${name}`, `${out}/lowland/${name}`, { recursive: true });
mkdirSync(`${out}/images`);
cpSync(`${host}/images/workspace.erofs`, `${out}/images/workspace.erofs`);
cpSync(`${relay}/_bridge`, `${out}/_bridge`, { recursive: true });
cpSync(`${relay}/index.html`, `${out}/_bridge/unavailable.html`);
cpSync(new URL("http.js", import.meta.url), `${out}/http.js`);
writeFileSync(`${out}/origins.json`, '{ "origins": { "8080": "", "8081": "" }, "dynamic": [] }\n');

function edit(from, to, changes) {
  let text = readFileSync(from, "utf8");
  for (const [old, now] of changes) {
    if (text.split(old).length !== 2) throw new Error(`${from}: not once: ${old}`);
    text = text.replace(old, () => now);
  }
  writeFileSync(to, text);
}
edit(`${host}/boot.js`, `${out}/boot.js`, [
  ['new Request(origins[key] + "/window.js")', 'new Request(location.origin + "/window.js")'],
  ['new URL(origins[key]).host', "location.host"],
]);
edit(`${host}/display-host.js`, `${out}/display-host.js`, [
  ["src.pathname = url.pathname;", 'src.pathname = src.pathname.replace(/\\/$/, "") + url.pathname;'],
]);
edit(`${relay}/_bridge_sw.js`, `${out}/_bridge_sw.js`, [
  [
    `sw.addEventListener("fetch", (event) => {
  const { pathname } = new URL(event.request.url);`,
    `// The page's own files. Everything else belongs to the port of the frame that asks.
const own =
  /^\\/(?:|(?:index|blank)\\.html|(?:boot|client|http|display-host)\\.js|origins\\.json|(?:display|lowland|images)\\/.*)$/;
const guest = /^\\/_guest\\/(\\d+)(\\/.*)$/;
const in_guest = (href) => href && guest.exec(new URL(href).pathname)?.[1];

/** @param {URL} url */
async function port_of(url, client, referrer) {
  return (
    in_guest(client?.url) ??
    in_guest(referrer) ??
    // VS Code's workers start from blob: URLs, which do not say whose they are.
    (/^\\/(?:stable-|oss-|_static\\/|vscode-remote-resource)/.test(url.pathname) ? "9888" : undefined)
  );
}

async function route(event) {
  const { request } = event;
  const url = new URL(request.url);
  if (guest.test(url.pathname)) return proxy(request, request.url);
  const client = event.clientId && (await sw.clients.get(event.clientId));
  const port = await port_of(url, client, request.referrer);
  if (!port) return fetch(request);
  url.pathname = "/_guest/" + port + url.pathname;
  // So that the new document's own requests say which port they are for.
  if (request.mode === "navigate" && request.method === "GET") return Response.redirect(url.href, 307);
  return proxy(request, url.href);
}

sw.addEventListener("fetch", (event) => {
  const { origin, pathname } = new URL(event.request.url);
  if (origin !== location.origin || own.test(pathname)) return;`,
  ],
  ["event.respondWith(proxy(event.request));", "event.respondWith(route(event));"],
  ["async function proxy(request) {", "async function proxy(request, href) {"],
  ["      url: request.url,\n", "      url: href,\n"],
  ['fetch("/index.html"', 'fetch("/_bridge/unavailable.html"'],
  [
    `      acquirePort().then((port) => {
        if (port)
          port.postMessage({ type: "websocket", url: data.url,`,
    `      acquirePort().then(async (port) => {
        const url = new URL(data.url);
        if (!guest.test(url.pathname))
          url.pathname = "/_guest/" + (await port_of(url, event.source)) + url.pathname;
        if (port)
          port.postMessage({ type: "websocket", url: url.href,`,
  ],
]);
