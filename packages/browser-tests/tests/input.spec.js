import { expect, test } from "@playwright/test";

test("turns browser input into evdev events", async ({ page }) => {
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof globalThis.recordInput)).toBe("function");
  await page.evaluate(() => globalThis.recordInput());
  const take = () => page.evaluate(() => globalThis.takeInput());

  // The element is 200 by 100 at (100, 50), and an axis runs from 0 to 32767.
  await page.mouse.move(150, 125);
  const position = [
    [3, 0, 8192],
    [3, 1, 24575],
  ];
  expect((await take()).at(-1)).toEqual(["pointer", ...position]);
  await page.mouse.down();
  await page.mouse.up();
  expect(await take()).toEqual([
    ["pointer", ...position, [1, 0x110, 1]],
    ["pointer", ...position, [1, 0x110, 0]],
  ]);

  // Scrolling down is negative. Half a notch sends no whole one yet.
  await page.mouse.wheel(0, 50);
  await expect.poll(take).toEqual([["pointer", [2, 11, -60]]]);
  await page.mouse.wheel(0, 50);
  await expect.poll(take).toEqual([["pointer", [2, 11, -60], [2, 8, -1]]]);

  // The click gave the element the keyboard. Losing it releases held keys.
  await page.keyboard.down("a");
  await page.keyboard.down("a");
  expect(await take()).toEqual([["keyboard", [1, 30, 1]]]);
  await page.evaluate(() => document.activeElement.blur());
  expect(await take()).toEqual([["keyboard", [1, 30, 0]]]);

  await page.evaluate(() => globalThis.stopInput());
  await page.mouse.move(160, 100);
  expect(await take()).toEqual([]);
});
