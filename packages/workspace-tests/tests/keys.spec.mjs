// SPDX-License-Identifier: MIT
import { test, expect, app, button, nested, check_shell, shell_command } from "./guest.mjs";

const active = (desk) => desk.locator("article.active:visible .caption");
const tabs = (desk) => desk.locator("nav .label");
const chosen = (desk) => desk.locator("nav .selected .label");
const input = (term) => term.locator(".xterm-helper-textarea");

test("workspace chords work from a shell, an editor and a nested preview", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  const panes = desk.locator("article:visible");
  await shell_command(page, term, "cd /tmp; echo '# Title' >note.md; edit note.md &");
  const editor = nested(desk, "note.md").locator(".cm-content");
  await expect(editor).toBeFocused();
  await expect(panes).toHaveCount(2);

  // The key never reaches the app that had focus.
  await page.keyboard.press("Control+Shift+[");
  await expect(input(term)).toBeFocused();
  await page.keyboard.press("Control+Shift+]");
  await expect(editor).toBeFocused();
  await expect(editor).toHaveText("# Title");
  await expect(nested(desk, "note.md").locator("output")).toHaveText("Saved");

  // Files embeds Preview, so the chord crosses two documents.
  await page.keyboard.press("Control+Shift+[");
  await shell_command(page, term, "files &");
  const files = desk.locator('iframe[title="/tmp"], iframe[title="Files"]').contentFrame();
  await files.getByRole("button", { name: "Preview pane" }).click();
  await files.getByRole("option", { name: /note/ }).click();
  const preview = files.frameLocator("aside iframe");
  await button(preview, "Source").click();
  await preview.locator(".cm-content").focus();
  const count = await desk.locator("article").count();
  await page.keyboard.press("Control+Shift+Enter");
  await expect(desk.locator("article")).toHaveCount(count + 1);
  // It starts in the folder of the pane that had focus.
  await expect(
    desk.locator("article.active:visible iframe").contentFrame().locator(".xterm-rows > div").first(),
  ).toHaveText("/tmp #");
});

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

test("the menu button reads the command path inwards and the keyboard outwards", async ({
  page,
}) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  const options = desk.getByRole("option");
  const order = async (...labels) => {
    await expect(options.filter({ hasText: "Processes" })).toBeVisible();
    const all = (await options.allInnerTexts()).map((text) => text.split("\n")[0]);
    const found = labels.map((label) => all.indexOf(label));
    expect(found).not.toContain(-1);
    expect(found).toEqual(found.toSorted((a, b) => a - b));
  };
  await input(term).focus();
  await page.keyboard.press("Control+Shift+Space");
  await order("Scroll to top", "Clear scrollback", "Close pane", "Rename workspace", "Edit", "Files", "Terminal");
  await page.keyboard.press("Escape");
  await button(desk, "Commands").click();
  await order("Edit", "Files", "Terminal", "Rename workspace", "Close pane", "Scroll to top", "Clear scrollback");
  // The same direction breaks ties between equally good matches.
  await page.keyboard.type("close");
  await expect(options.first()).toHaveText(/Close workspace/);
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

test("the first key in a new app reaches its control", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const opened = desk.locator("article.active:visible iframe").contentFrame();
  const line = opened.locator(".xterm-rows > div").first();
  await shell_command(page, nested(desk, "Terminal"), "cd /tmp; echo recalled");
  await expect(tabs(desk)).toHaveText("tmp");
  await page.keyboard.press("Control+Shift+Enter");
  await expect(line).toHaveText("/tmp #");
  await page.keyboard.press("ArrowUp");
  await expect(line).toHaveText("/tmp # cd /tmp; echo recalled");

  // Typed text arrives once.
  await page.keyboard.press("Control+Shift+Enter");
  await expect(line).toHaveText("/tmp #");
  await page.keyboard.type("processes &");
  await expect(line).toHaveText("/tmp # processes &");
  await page.keyboard.press("Enter");
  const tasks = nested(desk, "Processes").locator("tbody button");
  await expect(tasks.first()).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(tasks.first()).toBeFocused();
});

test("shortcuts follow a click into another pane", async ({ page, browserName }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  await shell_command(page, term, "files &");
  const files = nested(desk, "Files").getByRole("listbox");
  // WebKit doesn't focus an app that nobody has used yet. The first key does.
  if (browserName === "webkit") await expect(files).toBeVisible();
  else await expect(files).toBeFocused();
  const current = active(desk);
  await term.locator(".xterm-screen").click();
  await expect(current).toContainText("Terminal");
  await page.keyboard.press("Control+Shift+BracketRight");
  await expect(current).toContainText("Files");
  // Leave by the shell's own exit. The keyboard moves on to what remains.
  await term.locator(".xterm-screen").click();
  await page.keyboard.type("exit\n");
  await expect(desk.locator("article")).toHaveCount(1);
  await page.keyboard.press("End");
  await expect(files.getByRole("option").last()).toHaveAttribute("aria-selected", "true");
});
