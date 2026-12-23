import { expect, test } from "@playwright/test";

test.use({
  // Playwright's Chromium headless shell, unlike Chromium itself, crashes on an
  // out-of-bounds access that wasm code leaves to the trap handler to catch.
  launchOptions: async ({ browserName }, use) => {
    await use(
      browserName === "chromium" ? { args: ["--js-flags=--wasm-enforce-bounds-checks"] } : {},
    );
  },
});

// Every engine reports traps, and above all stack overflow, as its own errors.
test("kills a process when any of its threads traps", async ({ page }) => {
  page.on("console", (message) => console.log(`[browser] ${message.text()}`));
  page.on("pageerror", (error) => console.error(`[browser] ${error.stack ?? error}`));

  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof window.threadTraps)).toBe("function");
  await page.evaluate(() => window.threadTraps());
});

test("delivers a trap as a SIGSEGV that nothing survives", async ({ page }) => {
  page.on("console", (message) => console.log(`[browser] ${message.text()}`));
  page.on("pageerror", (error) => console.error(`[browser] ${error.stack ?? error}`));

  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof window.trapSignals)).toBe("function");
  await page.evaluate(() => window.trapSignals());
});
