// SPDX-License-Identifier: MIT
import { type Connect, defineConfig } from "vite";

// Shared memory needs these. The deployed site gets them from public/_headers. Vite's own `headers`
// options leave them out of 304 replies, and WebKit then refuses to start a worker.
function isolate({ middlewares }: { middlewares: Connect.Server }) {
  middlewares.use((_request, response, next) => {
    response.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
    response.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    next();
  });
}

export default defineConfig({
  build: {
    assetsDir: "static",
    // The oldest browsers that Lowland runs in: see docs/architecture.md.
    target: ["chrome137", "edge137", "firefox131", "safari27.0"],
  },
  worker: { format: "es" },
  plugins: [{ name: "isolate", configureServer: isolate, configurePreviewServer: isolate }],
});
