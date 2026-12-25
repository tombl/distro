// SPDX-License-Identifier: MIT
import { test, expect, app, button, nested, check_shell, shell_command } from "./guest.mjs";

const active = (desk) => desk.locator("article.active:visible .caption");
const tabs = (desk) => desk.locator("nav .label");
const chosen = (desk) => desk.locator("nav .selected .label");
const input = (term) => term.locator(".xterm-helper-textarea");

test("chords switch workspaces, and a pane title takes plain keys", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const first = desk.locator("article iframe").first().contentFrame();
  await shell_command(page, first, "cd /usr");
  await expect(tabs(desk)).toHaveText("usr");
  await button(desk, "New workspace").click();
  await expect(tabs(desk)).toHaveCount(2);
  const second = desk.locator("article iframe").nth(1).contentFrame();
  await expect(second.locator(".xterm-rows")).toContainText("/usr #");
  await shell_command(page, second, "cd /tmp");
  await expect(chosen(desk)).toHaveText("tmp");
  await page.keyboard.press("Control+Shift+PageUp");
  await expect(chosen(desk)).toHaveText("usr");
  await expect(input(first)).toBeFocused();
  await page.keyboard.press("Control+Shift+PageDown");
  await expect(chosen(desk)).toHaveText("tmp");
  await expect(input(second)).toBeFocused();

  await page.keyboard.press("Control+Shift+.");
  await expect(active(desk)).toBeFocused();
  await page.keyboard.press("PageUp");
  await expect(chosen(desk)).toHaveText("usr");
  await expect(active(desk)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(input(first)).toBeFocused();
  // Ordinary control keys still belong to the shell.
  await page.keyboard.type("echo one two");
  await page.keyboard.press("Control+w");
  await page.keyboard.type("three");
  await page.keyboard.press("Enter");
  await expect(first.locator(".xterm-rows")).toContainText("one three");
});

test("a chord draws the title's ring even after a click", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const pane = desk.locator("article").first();
  await pane.locator(".caption").click();
  await expect(input(nested(desk, "Terminal"))).toBeFocused();
  await expect(pane).toHaveCSS("outline-width", "1px");
  await page.keyboard.press("Control+Shift+.");
  await expect(pane.locator(".caption")).toBeFocused();
  await expect(pane).toHaveCSS("outline-width", "2px");
  await page.keyboard.press("Escape");
  await expect(input(nested(desk, "Terminal"))).toBeFocused();
  await expect(pane).toHaveCSS("outline-width", "1px");
});
