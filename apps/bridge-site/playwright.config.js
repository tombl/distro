import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  timeout: 60_000,
  workers: 1,
  webServer: {
    command: "vite",
    env: { NO_COLOR: "1" },
    wait: { stdout: /Local: +http:\/\/127\.0\.0\.1:(?<main_port>\d+)/ },
    reuseExistingServer: false,
  },
  // The page must be same-site with the bridge's *.bridge.localhost origins.
  use: { baseURL: `http://main.bridge.localhost:${process.env.MAIN_PORT}` },
  // WebKit doesn't resolve *.localhost subdomains, so the bridge origin is
  // unreachable there; chromium and firefox both do.
  projects: [
    {
      name: "chromium",
      use: {
        browserName: "chromium",
        launchOptions: {
          // Playwright disables third-party storage partitioning by default,
          // which hid a real-Chrome breakage: force it on so the suite matches
          // reality. The flag replaces playwright's --disable-features list,
          // which is stability cosmetics we can live without on localhost.
          args: ["--disable-features=Translate", "--enable-features=ThirdPartyStoragePartitioning"],
        },
      },
    },
    { name: "firefox", use: { browserName: "firefox" } },
  ],
});
