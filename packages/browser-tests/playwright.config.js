import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  timeout: 180_000,
  workers: 1,
  webServer: {
    command: "vite build && vite preview --host 127.0.0.1",
    env: { NO_COLOR: "1" },
    wait: {
      stdout: /Local: +(?<playwright_test_base_url>http:\/\/127\.0\.0\.1:\d+)/,
    },
    reuseExistingServer: false,
  },
  projects: ["chromium", "firefox", "webkit"].map((browserName) => ({
    name: browserName,
    use: { browserName },
  })),
});
