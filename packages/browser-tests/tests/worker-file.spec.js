import { expect, test } from "@playwright/test";

// A site can be deployed, or an installed one upgraded, while a page is open.
test("programs start after the worker's file has gone", async ({ page }) => {
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof globalThis.bootThenStart)).toBe("function");
  // It also turns off the browser's HTTP cache, which may have dropped the file.
  await page.exposeFunction("removeWorker", async () => {
    await page.context().route("**/worker-*.js", (route) => route.fulfill({ status: 404 }));
  });
  const times = await page.evaluate(() => globalThis.bootThenStart("removeWorker", 3));
  expect(times).toHaveLength(3);
});
