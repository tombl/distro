// SPDX-License-Identifier: MIT
// Optional Playwright runner for scripts/bench-busybox.js. Only serve the
// requested build, which may be outside this checkout, and its benchmark data.
import { chromium, firefox, webkit } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";

export async function openBrowser(name, host, initcpio) {
  const type = { chromium, firefox, webkit }[name];
  if (!type?.launch) throw new Error("expected chromium, firefox or webkit");
  const root = new URL("../", host);
  const server = createServer(async ({ url }, response) => {
    response.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    response.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
    const send = (type, data) => response.writeHead(200, { "Content-Type": type }).end(data);
    try {
      if (url === "/") {
        return send(
          "text/html",
          `<!doctype html><script type="importmap">{"imports":{"@lowland/bytes":"/bytes.js"}}</script>`,
        );
      }
      if (url === "/boot.cpio") return send("application/octet-stream", initcpio);
      if (url === "/bytes.js")
        return send(
          "text/javascript",
          await readFile(new URL("node_modules/@lowland/bytes/dist/index.js", root)),
        );
      if (url === "/vmlinux.wasm" || /^\/dist\/[\w/-]+\.js$/.test(url)) {
        return send(
          url.endsWith(".wasm") ? "application/wasm" : "text/javascript",
          await readFile(new URL(url.slice(1), root)),
        );
      }
      response.writeHead(404).end();
    } catch (error) {
      console.error(error);
      response.writeHead(500).end();
    }
  });
  const browser = await type.launch();
  async function close() {
    server.close();
    await browser.close();
  }
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const page = await browser.newPage();
    page.on("console", (message) => console.error(message.text()));
    page.on("pageerror", (error) => console.error(error));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    return { page, version: `${name} ${browser.version()}`, close };
  } catch (error) {
    await close();
    throw error;
  }
}
