import { defineConfig } from "@playwright/test";

// The porting template serves itself, so this starts none of the servers that
// playwright.config.ts does.
export default defineConfig({
  testDir: "./tests",
  testMatch: ["port.spec.ts"],
  outputDir: process.env.PLAYWRIGHT_OUTPUT_DIR ?? "./test-results",
  timeout: 180_000,
  workers: 1,
  use: { browserName: "chromium" },
});
