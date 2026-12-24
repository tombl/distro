import { createReadStream, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { extname, join, normalize } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { build, read } from "../lowland/test/build.ts";
import { busybox_image } from "../lowland/test/images.ts";
import { probes } from "../lowland/test/kernel/probe.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const types: Record<string, string> = {
  ".cpio": "application/octet-stream",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".erofs": "application/octet-stream",
  ".json": "application/json",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

// `node server.ts` serves this package: the scenario page, the workspace
// packages it imports, and the images it boots, which it builds before it
// starts to listen. `node server.ts --site` serves what tests/site.setup.ts
// built instead: the deployed site, and a signed repository of its packages.
const site = process.argv.includes("--site");
const dist = join(here, "../../apps/site/dist");

const images = new Map(
  site
    ? []
    : [
        ["probes.cpio", await probes()],
        ["rootfs.erofs", await read(await build(busybox_image))],
      ],
);

// Production and previews fetch the independently published repository. The
// site test serves the exact candidate repository so it can validate an
// install before those packages have reached production. After installation
// the service worker controls the page, so Playwright's page-level route
// cannot intercept guest fetches: the served worker routes only package
// requests to the candidate repository, and still fetches other assets
// from assets.low.land directly.
async function siteServiceWorker() {
  const source = await readFile(join(dist, "service-worker.js"), "utf8");
  const patched = source
    .replace("  const { request } = event;", "  let { request } = event;")
    .replace(
      "  const url = new URL(request.url);",
      `  let url = new URL(request.url);
  if (url.hostname === "assets.low.land" && url.pathname.startsWith("/apk/")) {
    request = new Request(new URL(url.pathname + url.search, location.origin), request);
    url = new URL(request.url);
  }`,
    );
  if (
    !patched.includes('url.hostname === "assets.low.land"') ||
    !patched.includes("let { request }")
  ) {
    throw new Error("the site's service worker no longer matches the test's routing patch");
  }
  return patched;
}

/** A module from the checkout, as JavaScript. */
async function script(path: string) {
  return stripTypeScriptTypes(await readFile(join(here, path), "utf8"));
}

// Resolves a request path to a file, or to generated contents.
async function resolve(relative: string) {
  if (site) {
    if (relative === "service-worker.js") return { contents: await siteServiceWorker() };
    return relative.startsWith("apk/")
      ? join(here, "build/packages", relative.slice("apk/".length))
      : join(dist, relative);
  }
  if (relative.startsWith("lowland/dist/")) return join(here, "node_modules", relative);
  if (relative === "app.js") return { contents: await script("src/app.ts") };
  if (relative === "service-worker.js")
    return { contents: await script("../../apps/site/src/scripts/service-worker.ts") };
  // The disk worker imports the same machine modules as the page.
  if (relative === "opfs-disk-worker.js")
    return { contents: await script("../../apps/site/src/scripts/opfs-disk-worker.ts") };
  const image = images.get(relative);
  if (image) return { contents: image };
  return join(here, relative);
}

function isFile(path: string) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

const isolation = {
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Opener-Policy": "same-origin",
};

// Give each guest listener a distinct loopback origin and service worker.
// Only the site project needs the relay. App slots are leased until close.
async function relay() {
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    const file = join(here, "../../apps/bridge-site/public", path);
    if (!path.startsWith("/_bridge") || !isFile(file)) return response.writeHead(404).end();
    response.writeHead(200, {
      ...isolation,
      "Cross-Origin-Resource-Policy": "cross-origin",
      "Content-Type": types[extname(path)] ?? "application/octet-stream",
    });
    createReadStream(file).pipe(response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing relay address");
  return "http://127.0.0.1:" + address.port;
}

const [workspace, ...dynamic] = site ? await Promise.all(Array.from({ length: 7 }, relay)) : [];

const server = createServer(async (request, response) => {
  // WebKit can cancel an isolated page for good if the reply comes within a few milliseconds.
  // apps/site/src/scripts/service-worker.ts explains the wait.
  if (request.headers["sec-fetch-dest"] === "document") await sleep(20);
  const pathname = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
  const relative = normalize(pathname === "/" ? "index.html" : pathname.slice(1));
  if (site && relative === "origins.json") {
    response.writeHead(200, { "Content-Type": "application/json", ...isolation });
    response.end(JSON.stringify({ origins: { 8080: workspace }, dynamic }));
    return;
  }
  if (relative.startsWith("..") || relative.startsWith("/")) {
    response.writeHead(403).end();
    return;
  }
  let path;
  try {
    path = await resolve(relative);
  } catch (error) {
    console.error(
      `failed to resolve ${relative}:`,
      error instanceof Error && "stderr" in error ? error.stderr : error,
    );
    response.writeHead(500).end();
    return;
  }
  if (typeof path === "object") {
    response.writeHead(200, {
      "Content-Type": types[extname(relative)] ?? "application/octet-stream",
      ...isolation,
    });
    response.end(path.contents);
    return;
  }
  if (!isFile(path)) {
    response.writeHead(404).end();
    return;
  }
  const { size } = statSync(path);
  const type = types[extname(path)] ?? "application/octet-stream";
  const range = request.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
  if (!range && size === 0) {
    response.writeHead(200, {
      "Content-Type": type,
      "Accept-Ranges": "bytes",
      "Content-Length": 0,
      ...isolation,
    });
    response.end();
    return;
  }
  const start = range ? Number(range[1]) : 0;
  const end = range && range[2] !== "" ? Number(range[2]) : size - 1;
  if (start < 0 || end < start || end >= size) {
    response.writeHead(416, { "Content-Range": `bytes */${size}` }).end();
    return;
  }
  response.writeHead(range ? 206 : 200, {
    "Content-Type": type,
    "Accept-Ranges": "bytes",
    "Content-Length": end - start + 1,
    ...(range ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}),
    ...isolation,
  });
  if (request.method === "HEAD") response.end();
  else createReadStream(path, { start, end }).pipe(response);
});

server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing server address");
  console.log(`Listening on http://127.0.0.1:${address.port}`);
});
