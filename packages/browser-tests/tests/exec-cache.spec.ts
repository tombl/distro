import { expect, test } from "./opfs.ts";

test("runs a program from the exec cache, and its new contents once the page rewrites it", async ({
  page,
}) => {
  page.on("pageerror", (error) => console.error(`[browser] ${error.stack ?? error}`));
  await page.goto("/");
  test.skip(
    !(await page.evaluate(() => typeof navigator.storage?.getDirectory === "function")),
    "browser does not expose OPFS",
  );
  await expect.poll(() => page.evaluate(() => typeof window.execCacheOpfs)).toBe("function");
  const { runs, hit, rewritten, seen } = await page.evaluate(() => window.execCacheOpfs());
  expect(runs[0]).toMatch(/^BusyBox v1/);
  expect(runs).toEqual([runs[0], runs[0], runs[0]]);
  expect(hit).toBe(true);
  expect(rewritten, JSON.stringify(seen)).toBe(`BusyBox v7`);
});
