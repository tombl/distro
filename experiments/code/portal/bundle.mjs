// Makes static files of a harness build:
//   node bundle.mjs EXPERIMENTS/WINDOWS/BUILD/HOST EXPERIMENTS/WINDOWS/BUILD/RELAY OUT [ports]
// With "ports", local.mjs serves OUT, on one port of this machine for the page
// and one for each guest port, as the harness does. Otherwise all is on one
// origin, for serve.mjs or any host that sends its headers. That doesn't work in
// Firefox, where a page can't start isolated workers under the service worker it
// then has: https://bugzilla.mozilla.org/show_bug.cgi?id=1613912
// Files under _app/HASH/ never change, so browsers may keep them for good.
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
const [host, relay, to, mode] = process.argv.slice(2);
const ports = mode === "ports";
const site = ports ? `${to}/host` : to;
const out = `${site}/_app/new`;
rmSync(to, { recursive: true, force: true });
mkdirSync(`${out}/lowland`, { recursive: true });
for (const name of ["boot.js", "client.js", "display"])
  cpSync(`${host}/${name}`, `${out}/${name}`, { recursive: true });
for (const name of ["dist", "assets", "LICENSE"])
  cpSync(`${host}/lowland/${name}`, `${out}/lowland/${name}`, { recursive: true });
mkdirSync(`${out}/images`);
cpSync(`${host}/images/workspace.erofs`, `${out}/images/workspace.erofs`);
cpSync(new URL("fetch.js", import.meta.url), `${out}/fetch.js`);
if (ports) {
  cpSync(relay, `${to}/relay`, { recursive: true });
  cpSync(`${host}/http.js`, `${out}/http.js`);
} else {
  cpSync(`${relay}/_bridge`, `${site}/_bridge`, { recursive: true });
  cpSync(`${relay}/index.html`, `${site}/_bridge/unavailable.html`);
  cpSync(new URL("http.js", import.meta.url), `${out}/http.js`);
  writeFileSync(`${out}/origins.json`, '{ "origins": { "8080": "", "8081": "" }, "dynamic": [] }\n');
}

function edit(from, to, changes) {
  let text = readFileSync(from, "utf8");
  for (const [old, now] of changes) {
    if (text.split(old).length !== 2) throw new Error(`${from}: not once: ${old}`);
    text = text.replace(old, () => now);
  }
  writeFileSync(to, text);
}
edit(`${host}/boot.js`, `${out}/boot.js`, [
  ['from "./http.js";', 'from "./http.js";\nimport { guestFetch } from "./fetch.js";'],
  ["httpToFetch((request) => fetch(request))", "httpToFetch(guestFetch)"],
  ['fetch("/images/" + name + ".erofs")', 'fetch(new URL("images/" + name + ".erofs", import.meta.url))'],
  ...(ports
    ? // Earlier copies told browsers to keep /origins.json for good.
      [['fetch("/origins.json")', 'fetch("/ports.json")']]
    : [
        ['new Request(origins[key] + "/window.js")', 'new Request(location.origin + "/window.js")'],
        ["new URL(origins[key]).host", "location.host"],
        ['fetch("/origins.json")', 'fetch(new URL("origins.json", import.meta.url))'],
      ]),
]);
edit(`${host}/window.js`, `${out}/window.js`, [['"../display/display.js"', '"./display/display.js"']]);
edit(`${host}/display-host.js`, `${out}/display-host.js`, ports ? [] : [
  ["src.pathname = url.pathname;", 'src.pathname = src.pathname.replace(/\\/$/, "") + url.pathname;'],
]);

const hash = createHash("sha256");
for (const entry of readdirSync(out, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => `${entry.parentPath}/${entry.name}`)
  .sort())
  hash.update(entry.slice(out.length) + "\0").update(readFileSync(entry)).update("\0");
const app = `/_app/${hash.digest("hex").slice(0, 16)}`;
renameSync(out, site + app);
const imports = ["devices", "guest", "machine", "network"].map((name) => [
  `"/lowland/dist/${name}/index.js"`,
  `"${app}/lowland/dist/${name}/index.js"`,
]);
edit(`${host}/index.html`, `${site}/index.html`, [
  ...imports,
  // Earlier copies of the demo gave the page itself a service worker.
  ...(ports
    ? [
        [
          '  <script type="module">\n',
          `  <script type="module">
    for (const old of (await navigator.serviceWorker?.getRegistrations()) ?? []) await old.unregister();
    if (navigator.serviceWorker?.controller) {
      location.reload();
      await new Promise(() => {});
    }
`,
        ],
      ]
    : []),
  ['"./boot.js"', `"${app}/boot.js"`],
]);
if (ports) process.exit();

edit(`${relay}/_bridge_sw.js`, `${site}/_bridge_sw.js`, [
  [
    `sw.addEventListener("fetch", (event) => {
  const { pathname } = new URL(event.request.url);`,
    `// The page's own files. Everything else belongs to the port of the frame that asks.
const own = /^\\/(?:|index\\.html|_app\\/.*)$/;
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
