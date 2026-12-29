import { read_artifact, rootfs } from "lowland/test";
import { defineConfig, preview } from "vite";

// The bridge's origins, from public/ and with the headers that readme.md asks
// a host for. Any path that isn't a file is the not-connected page.
const bridge = {
  name: "bridge",
  async config() {
    const { httpServer } = await preview({
      root: import.meta.dirname,
      configFile: false,
      build: { outDir: "public" },
      preview: { host: "127.0.0.1" },
      plugins: [
        {
          name: "headers",
          configurePreviewServer({ middlewares }) {
            middlewares.use("/_bridge", (_request, response, next) => {
              response.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
              response.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
              next();
            });
          },
        },
      ],
    });
    // Guests are this origin with a port in place of "hub".
    const hub = `http://hub.bridge.localhost:${httpServer.address().port}`;
    return { define: { HUB_ORIGIN: JSON.stringify(hub) } };
  },
  configureServer({ middlewares }) {
    // Vite's own `headers` option leaves these out of 304 replies.
    middlewares.use((_request, response, next) => {
      response.setHeader("Cross-Origin-Opener-Policy", "same-origin");
      response.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
      next();
    });
    middlewares.use("/rootfs.erofs", (_request, response, next) => {
      read_artifact(rootfs).then((disk) => response.end(disk), next);
    });
  },
};

// The pages with a virtual machine, on an origin of their own.
export default defineConfig({
  root: "tests",
  plugins: [bridge],
  server: { host: "127.0.0.1" },
});
