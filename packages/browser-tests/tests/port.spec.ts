import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { build, createServer, preview } from "vite";

const root = fileURLToPath(new URL("../../../templates/port", import.meta.url));

for (const mode of ["dev", "preview"]) {
  test(`runs the porting template with vite ${mode}`, async ({ page }) => {
    const options = { root, logLevel: "error" as const };
    const listen = { host: "127.0.0.1", port: 0 };
    if (mode === "preview") await build(options);
    const server =
      mode === "dev"
        ? await createServer({ ...options, server: listen })
        : await preview({ ...options, preview: listen });
    try {
      if ("listen" in server) await server.listen();
      const requests: string[] = [];
      page.on("request", (request) => requests.push(new URL(request.url()).pathname));
      page.on("pageerror", (error) => console.error(error));
      const url = server.resolvedUrls?.local[0];
      if (!url) throw new Error("Vite did not start a local server");
      await page.goto(url);
      await expect(page.getByRole("status")).toHaveText("Hello from Linux on wasm!", {
        timeout: 60_000,
      });
      expect(requests).toContain("/hello.erofs");
      expect(requests.some((path) => path.includes("rootfs"))).toBe(false);
    } finally {
      await server.close();
    }
  });
}
