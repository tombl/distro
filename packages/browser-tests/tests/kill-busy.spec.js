import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  page.on("console", (message) => console.log(`[browser] ${message.text()}`));
  page.on("pageerror", (error) => console.error(`[browser] ${error.stack ?? error}`));
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof globalThis.killBusy)).toBe("function");
});

test("signals end programs that never enter the kernel", async ({ page }) => {
  const { stdout, status } = await page.evaluate(() => globalThis.killBusy());
  expect(stdout).toBe("KILL 137\nTERM 143\ntimeout 143\nraces 30\n");
  expect(status).toEqual({ code: 0, signal: null, success: true });
});

test("loops leave time on a cpu to others", async ({ page }) => {
  const { stdout, status } = await page.evaluate(() => globalThis.shareBusyCpu());
  expect(stdout).toBe("program\nunmount\nsync\ncaches\n49999995000000\n137\n137\n");
  expect(status).toEqual({ code: 0, signal: null, success: true });
});
