import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  page.on("console", (message) => console.log(`[browser] ${message.text()}`));
  page.on("pageerror", (error) => console.error(`[browser] ${error.stack ?? error}`));
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof globalThis.killBusy)).toBe("function");
});

test("SIGKILL ends programs that never enter the kernel", async ({ page, browserName }) => {
  await page.evaluate((endless) => globalThis.killBusy(endless), browserName === "webkit");
});

test("loops leave time on a cpu to others", async ({ page }) => {
  await page.evaluate(() => globalThis.shareBusyCpu());
});
