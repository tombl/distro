import { expect, test } from "@playwright/test";

const safari = (version) =>
  `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${version} Safari/605.1.15`;

async function limitsSleep(page) {
  page.on("console", (message) => console.log(`[browser] ${message.text()}`));
  page.on("pageerror", (error) => console.error(`[browser] ${error.stack ?? error}`));

  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof globalThis.limitsSleep)).toBe("function");
  return page.evaluate(() => globalThis.limitsSleep());
}

test("limits how long threads sleep only in WebKit", async ({ page, browserName }) => {
  expect(await limitsSleep(page)).toBe(browserName === "webkit");
});

for (const version of ["27.2", "27.3"]) {
  test.describe(`Safari ${version}`, () => {
    test.use({ userAgent: safari(version) });
    test("limits how long threads sleep", async ({ page, browserName }) => {
      test.skip(browserName !== "webkit");
      expect(await limitsSleep(page)).toBe(true);
    });
  });
}
