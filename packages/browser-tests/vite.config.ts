// SPDX-License-Identifier: MIT
import { setTimeout } from "node:timers/promises";
import { read_artifact } from "lowland/test";
import { defineConfig } from "vite";
import site from "../../apps/site/vite.config.ts";
import * as disks from "./tests/disks.ts";

export default defineConfig({
  ...site,
  plugins: [
    site.plugins,
    {
      name: "disks",
      configurePreviewServer({ middlewares }) {
        middlewares.use(async (request, response, next) => {
          // WebKit moves an isolated page to a new process, and can cancel it for good if the reply
          // comes within a few milliseconds. The wait can go once the browsers we support have the
          // fix for https://bugs.webkit.org/show_bug.cgi?id=325840.
          if (request.headers["sec-fetch-dest"] === "document") await setTimeout(20);
          const name = /^\/disks\/(\w+)$/.exec(request.url!)?.[1];
          if (!name) return next();
          read_artifact(disks[name as keyof typeof disks]).then((disk) => response.end(disk), next);
        });
      },
    },
  ],
});
