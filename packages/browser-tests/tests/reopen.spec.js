import { expect, test } from "@playwright/test";

test("opens and closes many guests in one page", async ({ page }) => {
  page.on("console", (message) => console.log(`[browser] ${message.text()}`));
  page.on("pageerror", (error) => console.error(`[browser] ${error.stack ?? error}`));

  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof globalThis.reopenGuests)).toBe("function");
  await page.evaluate(() => globalThis.reopenGuests(12));
});
