// SPDX-License-Identifier: MIT
import { test, expect, app, button, nested, check_shell } from "./guest.mjs";

const field = (root) => root.getByRole("combobox", { name: "Search commands" });
const action = (root, label) => root.getByRole("option").filter({ hasText: label });

async function open(page, root) {
  await page.keyboard.press("Control+Shift+p");
  await expect(field(root)).toBeFocused();
}

test("a narrow workspace offers keyboard and button access without app shortcuts", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 710 });
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  await button(desk, "Commands").click();
  const search = field(desk);
  await expect(search).toBeFocused();
  await search.fill("term");
  await expect(desk.getByRole("option", { selected: true })).toContainText("Terminal");
  await search.fill("zzzqq");
  await expect(desk.getByRole("option")).toHaveCount(0);
  await search.press("Enter");
  await expect(search).toBeFocused();
  await button(desk, "Close commands").click();
  await expect(nested(desk, "Terminal").locator(".xterm-helper-textarea")).toBeFocused();
  const title = desk.locator(".caption");
  await title.focus();
  await page.keyboard.press(":");
  await expect(search).toBeFocused();
  await expect(action(desk, "Clear scrollback")).toHaveCount(0);
  await search.press("Escape");
  await expect(title).toBeFocused();
});

test("the menu opens and closes at the same point across strip sizes", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const open = button(desk, "Commands");
  const close = button(desk, "Close commands");
  for (const width of [1120, 560, 360]) {
    await page.setViewportSize({ width, height: 710 });
    const before = await open.boundingBox();
    const x = before.x + 4,
      y = before.y + 4;
    await page.mouse.click(x, y);
    await expect(field(desk)).toBeFocused();
    expect(await close.boundingBox()).toEqual(before);
    await page.mouse.click(x, y);
    await expect(desk.locator(".palette")).toHaveCount(0);
    await expect(nested(desk, "Terminal").locator(".xterm-helper-textarea")).toBeFocused();
  }
});

test("late application results cannot replace a pressed command", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const gate = await desk.locator("body").evaluateHandle(async () => {
    const { palette } = await import("/palette.js");
    const more = Promise.withResolvers();
    const items = [{ source: "Table", label: "Clear sort", scope: 0 }];
    const choice = palette(items, "inside", more.promise);
    const resolve = (app) => more.resolve([app, ...items]);
    return { resolve, choice };
  });
  await desk.getByRole("option", { name: "Clear sort" }).hover();
  await page.mouse.down();
  await gate.evaluate(({ resolve }) => resolve({ source: "Applications", label: "Files", scope: 0 }));
  await page.mouse.up();
  await expect(desk.locator(".palette")).toHaveCount(0);
  expect(await gate.evaluate(({ choice }) => choice)).toMatchObject({ label: "Clear sort" });
});
