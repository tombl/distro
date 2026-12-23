// SPDX-License-Identifier: MIT
// Run a program on this computer with its windows in the default browser:
//   node scripts/native.ts [--no-open] [--watch] command [argument ...]
// Exits with the program's status. --watch rebuilds the built apps as they
// change and starts the program again in the same page.
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, watch } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { createServer as createSocketServer, type AddressInfo } from "node:net";
import { constants } from "node:os";
import { displayHost } from "../src/display/host.ts";
import { apps, build, bundle, prefix, src } from "./native-build.ts";

const args = process.argv.slice(2);
const flags = new Set<string>();
while (args[0]?.startsWith("--")) flags.add(args.shift()!);
const watching = flags.delete("--watch");
const quiet = flags.delete("--no-open");
if (!args.length || flags.size) {
  console.error("usage: node scripts/native.ts [--no-open] [--watch] command [argument ...]");
  process.exit(2);
}

// Only this user can reach the sockets. The directory comes from mkdtemp.
const sockets = mkdtempSync("/tmp/lowland-");
process.on("exit", () => rmSync(sockets, { recursive: true, force: true }));
const path = (port: number) => `${sockets}/display-${port}`;

const host = displayHost(
  {
    listen(port, handler) {
      const server = createSocketServer(async (socket) => {
        const input = socket.iterator({ destroyOnReturn: false });
        await handler({
          // Losing the client in any way ends its view.
          read: () =>
            input.next().then(
              ({ value }) => value ?? new Uint8Array(),
              () => new Uint8Array(),
            ),
          close: () => socket.destroy(),
        });
        socket.destroy();
      });
      server.listen(path(port));
      return { port, close: () => server.close() };
    },
  },
  {
    address: (port) => "unix:" + path(port),
    acquire: (port) => ({ origin: "http://localhost:" + port }),
  },
);

// Relay the display host's message ports to the page, by name.
let page: ServerResponse | undefined;
const ports = new Map<string, MessagePort>();
function attach(id: string, port: MessagePort) {
  ports.set(id, port);
  port.onmessage = ({ data }) => {
    if (data?.connection) {
      const connection = randomUUID();
      attach(connection, data.connection);
      data = { ...data, connection };
    }
    if (!data || data.ended) {
      ports.delete(id);
      port.close();
    }
    page?.write(JSON.stringify({ id, data }) + "\n");
    // The page's own display is the first. Programs ask it for any others.
    if (data?.address && !display) start((display = data.address));
  };
}

let display: string | undefined;
let child: ChildProcess | undefined;
let restarting = false;
function start(address: string) {
  restarting = false;
  child = spawn(args[0]!, args.slice(1), {
    stdio: "inherit",
    env: {
      ...process.env,
      LOWLAND_DISPLAY: address,
      PATH: `${prefix}/bin:${process.env.PATH}`,
    },
  });
  child.on("error", (error) => {
    console.error(error.message);
    process.exit(127);
  });
  child.on("exit", (code, signal) => {
    if (restarting) start(address);
    else process.exit(code ?? 128 + constants.signals[signal!]);
  });
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.on(signal, () => {
    if (child) child.kill(signal);
    else process.exit(128 + constants.signals[signal]);
  });

// Building one app must not need every other app's libraries.
const built = apps.filter((app) => existsSync(`${prefix}/bin/${app}`));
if (watching) await build(built).catch(() => {});
const script = await bundle("display/native.ts");
const html = readFileSync(src + "/display/native.html", "utf8").replace(
  "// native.js",
  () => script,
);

const server = createServer((request, response) => {
  const reply = (status: number, text: string) =>
    response.writeHead(status, { "Content-Type": "text/plain" }).end(text);
  // Other sites can send requests here, or point their own name at this port.
  // A browser always names the origin of a POST.
  const { host: name, origin } = request.headers;
  if (name !== url.host || (request.method !== "GET" && origin !== url.origin))
    return reply(403, "Forbidden");
  if (request.method === "GET" && request.url === "/")
    return response
      .writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy": "frame-ancestors 'none'",
      })
      .end(html);
  const [, action, id = ""] = request.url!.split("/");
  if (request.method !== "POST") return reply(404, "Not found");
  if (action === "events") {
    if (page) return reply(409, "This program is open in another tab.");
    page = response;
    response.writeHead(200, { "Content-Type": "application/x-ndjson" }).flushHeaders();
    // Leaving the page closes its displays and views.
    response.on("close", () => {
      page = undefined;
      for (const port of ports.values()) port.postMessage(null);
    });
    return;
  }
  if (action === "listen" && id && !ports.has(id)) {
    const { port1, port2 } = new MessageChannel();
    attach(id, port1);
    host.listen(port2);
  } else if (action === "close") ports.get(id)?.postMessage(null);
  else return reply(404, "Not found");
  reply(200, "");
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = new URL(`http://localhost:${(server.address() as AddressInfo).port}/`);

// Keep stdout for the program, so it still works in a pipeline.
console.error(url.href);
if (!quiet)
  spawn("xdg-open", [url.href], { stdio: "ignore", detached: true })
    .on("error", () => {})
    .unref();

if (watching) {
  const changed = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  let building = Promise.resolve();
  function rebuild() {
    // A shared file affects every app.
    const names = [...changed];
    changed.clear();
    building = building.then(async () => {
      try {
        await build(names.every((name) => apps.includes(name)) ? names : built);
        restarting = true;
        child?.kill();
      } catch {} // The compiler has printed why. Keep the last working version.
    });
  }
  for (const directory of ["windows", "display"])
    watch(`${src}/${directory}`, { recursive: true }, (_, file) => {
      if (!file || !/\.(c|h|ts|css|html)$/.test(file)) return;
      changed.add(directory === "windows" ? file.split("/")[0]! : directory);
      clearTimeout(timer);
      timer = setTimeout(rebuild, 100);
    });
}
