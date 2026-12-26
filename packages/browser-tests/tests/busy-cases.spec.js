import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  page.on("console", (message) => console.log(`[browser] ${message.text()}`));
  page.on("pageerror", (error) => console.error(`[browser] ${error.stack ?? error}`));
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof globalThis.killBusyCases)).toBe("function");
});

test("kill-busy.c", async ({ page, browserName }) => {
  await page.evaluate((endless) => globalThis.killBusyCases(endless), browserName === "webkit");
});

for (const cpus of [1, 2])
  test(`busy-cpu.c on ${cpus} cpus`, async ({ page }) => {
    await page.evaluate((cpus) => globalThis.busyCpuCases(cpus), cpus);
  });
