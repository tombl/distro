import { defineConfig } from "@playwright/test";

const baseURL = `http://localhost:${process.env.PORT ?? 5590}`;
export default defineConfig({
  testDir: "./tests",
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 20_000 },
  webServer: {
    // The first run may have to build the packages in the images.
    command: "pnpm start",
    timeout: 60 * 60_000,
    url: baseURL,
    reuseExistingServer: false,
  },
  use: { baseURL, viewport: { width: 1120, height: 680 } },
  projects: [
    { name: "chromium", use: { browserName: "chromium", launchOptions: { args: ["--disable-features=Translate", "--enable-features=ThirdPartyStoragePartitioning"] } } },
    { name: "firefox", use: { browserName: "firefox" } },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
});
