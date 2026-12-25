// SPDX-License-Identifier: MIT
import { test, expect, app, button, nested, check_shell, shell_command } from "./guest.mjs";

test("secondary click survives release and targets the tab without switching", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  await button(desk, "New workspace").click();
  await expect(desk.locator("nav section")).toHaveCount(2);
  await expect(
    desk.locator("article").last().frameLocator("iframe").locator(".xterm-rows"),
  ).toContainText("#");
  const label = desk.locator(".label").first();
  const box = await label.boundingBox();
  await page.mouse.move(box.x + 17, box.y + 12);
  await page.mouse.down({ button: "right" });
  await page.mouse.up({ button: "right" });
  const menu = desk.getByRole("menu");
  await expect(menu.getByRole("menuitem")).toHaveText(["Rename", "Close"]);
  await expect(label).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("End");
  await expect(menu.getByRole("menuitem", { name: "Close" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(label).toBeFocused();
  await label.press("Shift+F10");
  await expect(menu.getByRole("menuitem", { name: "Rename" })).toBeFocused();
  await page.keyboard.press("Enter");
  await desk.getByRole("textbox").fill("Build");
  await desk.getByRole("textbox").press("Enter");
  await expect(label).toHaveText("Build");
  await expect(label).toHaveAttribute("aria-pressed", "false");
  await label.click({ button: "right" });
  await menu.getByText("Close").click();
  await expect(desk.locator("nav section")).toHaveCount(1);
  await expect(label).not.toHaveText("Build");
});

test("a caption owns its view actions and dismisses when focus enters another frame", async ({
  page,
}) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  await shell_command(page, term, "edit notes.txt");
  const editor = nested(desk, "notes.txt");
  await expect(editor.locator(".cm-content")).toBeVisible();
  const caption = desk.locator(".caption").first();
  const menu = desk.getByRole("menu");
  await caption.click({ button: "right", position: { x: 60, y: 12 } });
  await expect(menu.getByRole("menuitem")).toHaveText([
    "Maximise",
    "Move to new workspace",
    "Close",
  ]);
  await editor.locator(".cm-content").click();
  await expect(menu).toHaveCount(0);
  await caption.press("Shift+F10");
  await page.keyboard.press("m");
  await page.keyboard.press("Enter");
  await expect(term.locator(".xterm-rows")).toBeVisible();
  await expect(editor.locator(".cm-content")).toBeHidden();
  await caption.click({ button: "right" });
  await menu.getByText("Restore").click();
  await expect(editor.locator(".cm-content")).toBeVisible();
});

test("a table heading offers only applicable sorts and the palette uses the same commands", async ({
  page,
}) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  await shell_command(page, nested(desk, "Terminal"), "printf 'Count\\n2\\n1\\n3\\n' | table");
  const table = desk.locator("article").last().frameLocator("iframe");
  const count = button(table, "Count");
  await count.click({ button: "right" });
  await expect(table.getByRole("menuitem")).toHaveText(["Sort ascending", "Sort descending"]);
  await table.getByRole("menuitem", { name: "Sort descending" }).click();
  await expect(table.locator("tbody tr").first().locator("td")).toHaveText("3");
  await count.press("Shift+F10");
  await expect(table.getByRole("menuitem")).toHaveText(["Sort ascending", "Clear sort"]);
  await page.keyboard.press("Escape");
  await expect(count).toBeFocused();
  await page.keyboard.press("Control+Shift+Space");
  await desk.getByRole("option", { name: "Clear sort" }).click();
  await expect(table.locator("tbody tr").first().locator("td")).toHaveText("2");
});

test("a held secondary press can slide into a command when the menu opens on press", async ({
  page,
}) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const box = await desk.locator("nav .label").first().boundingBox();
  await page.mouse.move(box.x + 48, box.y + 11);
  await page.mouse.down({ button: "right" });
  const menu = desk.getByRole("menu");
  // Platforms that send contextmenu on release support click-then-choose.
  if (!(await menu.isVisible())) {
    await page.mouse.up({ button: "right" });
    await expect(menu).toBeVisible();
    return;
  }
  const rename = await menu.getByRole("menuitem", { name: "Rename" }).boundingBox();
  await page.mouse.move(rename.x + 30, rename.y + 14, { steps: 8 });
  await page.mouse.up({ button: "right" });
  await expect(desk.getByRole("textbox")).toBeFocused();
});
