import { expect, test } from "@playwright/test";

test("shows what the guest writes to /dev/fb0 on a canvas", async ({ page }) => {
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof globalThis.framebuffer)).toBe("function");
  const result = await page.evaluate(() => globalThis.framebuffer());

  expect(result.status.success).toBe(true);
  expect(result.size).toEqual([640, 480]);
  expect(result.drawn).toEqual([255, 128, 16, 255]);
  expect(result.beside).toEqual([0, 0, 0, 255]);
  expect(result.transposed).toEqual([0, 0, 0, 255]);
  expect(result.emptied).not.toEqual(result.drawn);
  expect(result.restored).toEqual(result.drawn);
});
