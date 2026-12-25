import { defineConfig } from "@playwright/test";
import base from "./playwright.config.mjs";
export default defineConfig({ ...base, outputDir: process.env.OUT,
  webServer: { command: `node serve.mjs ${process.env.ROOT}`, url: base.use.baseURL, reuseExistingServer: false, timeout: 30000 } });
