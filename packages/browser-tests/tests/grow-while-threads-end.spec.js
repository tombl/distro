import { expect, test } from "@playwright/test";

test("grows a program's memory while its threads end", async ({ page }) => {
  page.on("console", (message) => console.log(`[browser] ${message.text()}`));
  page.on("pageerror", (error) => console.error(`[browser] ${error.stack ?? error}`));

  await page.goto("/");
  await expect
    .poll(() => page.evaluate(() => typeof globalThis.growWhileThreadsEnd))
    .toBe("function");
  await page.evaluate(() => globalThis.growWhileThreadsEnd());
});
