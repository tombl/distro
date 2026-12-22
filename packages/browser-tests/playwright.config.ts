import { defineConfig } from "@playwright/test";

const site = ["site-live.spec.ts"];
const setup = ["site.setup.ts"];
const serviceWorker = ["service-worker.spec.ts"];
const port = ["port.spec.ts"];

export default defineConfig({
  testDir: "./tests",
  outputDir: process.env.PLAYWRIGHT_OUTPUT_DIR ?? "./test-results",
  timeout: 180_000,
  workers: 1,
  webServer: [
    {
      // The first run builds the images, and may have to build BusyBox for them.
      command: "node server.ts",
      timeout: 30 * 60_000,
      wait: {
        stdout: /Listening on (?<playwright_test_base_url>http:\/\/127\.0\.0\.1:\d+)/,
      },
      reuseExistingServer: false,
    },
    {
      // The deployed site; site-live.spec.ts reads its URL from SITE_BASE_URL.
      command: "node server.ts --site",
      wait: {
        stdout: /Listening on (?<site_base_url>http:\/\/127\.0\.0\.1:\d+)/,
      },
      reuseExistingServer: false,
    },
  ],
  projects: [
    ...(["chromium", "firefox", "webkit"] as const).map((browserName) => ({
      name: browserName,
      use: { browserName },
      testIgnore: [...site, ...setup, ...serviceWorker, ...port],
    })),
    { name: "service-worker", use: { browserName: "chromium" }, testMatch: serviceWorker },
    { name: "site", testMatch: setup },
    {
      name: "site-live",
      use: { browserName: "chromium" },
      testMatch: site,
      dependencies: ["site"],
    },
    {
      name: "site-live-firefox",
      use: { browserName: "firefox" },
      testMatch: site,
      dependencies: ["site"],
    },
    { name: "port", use: { browserName: "chromium" }, testMatch: port },
  ],
});
