import { defineConfig } from "@playwright/test";

const port = ["port.spec.ts"];

export default defineConfig({
  testDir: "./tests",
  outputDir: process.env.PLAYWRIGHT_OUTPUT_DIR ?? "./test-results",
  timeout: 180_000,
  workers: 1,
  webServer: [
    {
      command: "node server.ts",
      wait: {
        stdout: /Listening on (?<playwright_test_base_url>http:\/\/127\.0\.0\.1:\d+)/,
      },
      reuseExistingServer: false,
    },
  ],
  projects: [
    ...(["chromium", "firefox", "webkit"] as const).map((browserName) => ({
      name: browserName,
      use: { browserName },
      testIgnore: port,
    })),
    { name: "port", use: { browserName: "chromium" }, testMatch: port },
  ],
});
