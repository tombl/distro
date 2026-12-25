import { expect, test } from "@playwright/test";

test("a shell grows its memory while its forks end", async ({ page }) => {
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof window.growWhileForksEnd)).toBe("function");
  const result = await page.evaluate(() => window.growWhileForksEnd());

  expect(result).toMatchObject({ stdout: "200000 200000\n", stderr: "", status: { code: 0 } });
});
