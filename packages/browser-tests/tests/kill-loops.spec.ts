import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  page.on("console", (message) => console.log(`[browser] ${message.text()}`));
  page.on("pageerror", (error) => console.error(`[browser] ${error.stack ?? error}`));
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof window.killLoops)).toBe("function");
});

// WebKit's terminate() never stops a loop in Wasm, so what waits for that waits
// for ever. The kernel does not wait for it unless other processes share memory.
test("SIGKILL ends programs that never enter the kernel", async ({ page, browserName }) => {
  await page.evaluate((endless) => window.killLoops(endless), browserName === "webkit");
});

test("other programs run beside loops on one CPU", async ({ page }) => {
  await page.evaluate(() => window.shareBusyCpu());
});
