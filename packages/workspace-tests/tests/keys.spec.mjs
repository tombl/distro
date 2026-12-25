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

test("a focused title shows its ring and moves its pane", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  await shell_command(page, term, "cd /tmp; echo x >note.md; edit note.md &");
  const note = desk.locator("article", { has: desk.locator('iframe[title="note.md"]') });
  const shell = desk.locator("article").first();
  await expect(nested(desk, "note.md").locator(".cm-content")).toBeFocused();
  const box = async (el) => {
    await expect(desk.locator("article[data-moving]")).toHaveCount(0);
    return el.boundingBox();
  };
  const right = await box(note);
  const left = await box(shell);
  expect(right.x).toBeGreaterThan(left.x);

  // Even when the workspace itself last saw a mouse, not a key.
  await note.locator(".caption").click();
  await expect(nested(desk, "note.md").locator(".cm-content")).toBeFocused();
  await page.keyboard.press("Control+Shift+.");
  await expect(note.locator(".caption")).toBeFocused();
  await expect(note).toHaveCSS("outline-width", "2px");
  await page.keyboard.press("Shift+ArrowLeft");
  await expect.poll(async () => (await box(note)).x).toBe(left.x);
  await expect.poll(async () => (await box(shell)).x).toBeGreaterThan(left.x);
  await expect(note.locator(".caption")).toBeFocused();

  // With no neighbour below, the pane takes the whole bottom edge.
  await page.keyboard.press("Shift+ArrowDown");
  await expect.poll(async () => (await box(note)).y).toBeGreaterThan(left.y);
  await expect.poll(async () => (await box(note)).width).toBeGreaterThan(left.width * 1.5);

  await page.keyboard.press("Shift+PageDown");
  await expect(tabs(desk)).toHaveCount(2);
  await expect(desk.locator("article:visible")).toHaveCount(1);
  await expect(note.locator(".caption")).toBeFocused();
  await page.keyboard.press("Shift+PageUp");
  await expect(tabs(desk)).toHaveCount(1);
  await expect(desk.locator("article:visible")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(nested(desk, "note.md").locator(".cm-content")).toBeFocused();
  await expect(note).toHaveCSS("outline-width", "1px");
});
