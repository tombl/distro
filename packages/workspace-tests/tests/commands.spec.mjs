// SPDX-License-Identifier: MIT
import {
  test,
  expect,
  app,
  button,
  nested,
  check_shell,
  choose_command,
  shell_command,
} from "./guest.mjs";

const field = (root) => root.getByRole("combobox", { name: "Search commands" });
const action = (root, label) => root.getByRole("option").filter({ hasText: label });

async function open(page, root) {
  await page.keyboard.press("Control+Shift+p");
  await expect(field(root)).toBeFocused();
}

test("commands follow the focused path from a Markdown link through Files", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  await open(page, desk);
  await expect(action(desk, "Clear scrollback")).toBeVisible();
  await field(desk).press("Escape");
  await expect(term.locator(".xterm-helper-textarea")).toBeFocused();

  await shell_command(page, term, "files");
  const files = nested(desk, "Files");
  await files.getByRole("button", { name: "Preview pane" }).click();
  await files.getByRole("option", { name: /README/ }).click();
  const preview = files.frameLocator("aside iframe");
  const doc = nested(preview, "Markdown");
  await doc.getByRole("link", { name: "Using pipes" }).focus();
  await page.keyboard.press("Control+Shift+Space");
  await expect(field(desk)).toBeFocused();
  for (const label of ["Show source", "Edit README"])
    await expect(action(desk, label)).toBeVisible();
  await expect(desk.getByRole("option", { name: "Terminal", exact: true })).toBeVisible();
  await expect(action(desk, "Clear scrollback")).toHaveCount(0);
  await field(desk).fill("show source");
  await page.keyboard.press("Enter");
  await expect(preview.locator(".cm-content")).toBeVisible();
  await button(files, "Back to files").click();
  await open(page, desk);
  await expect(action(desk, "Show page")).toHaveCount(0);
  await expect(action(desk, "Shell here")).toBeVisible();
  await field(desk).press("Escape");
  await expect(files.locator("#list")).toBeFocused();
});

test("commands preserve an editor's caret and never offer a sibling's Save", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  await shell_command(page, term, "edit one.txt &");
  const first = nested(desk, "one.txt");
  const text = first.locator(".cm-content");
  await text.fill("hello");
  await shell_command(page, term, "edit two.txt &");
  const second = nested(desk, "two.txt");
  await second.locator(".cm-content").fill("two");
  await text.focus();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await open(page, desk);
  await field(desk).fill("sv");
  await expect(desk.getByRole("option")).toHaveCount(2);
  await field(desk).press("PageDown");
  await expect(desk.getByRole("option", { selected: true })).toContainText("Save and close");
  await field(desk).press("PageUp");
  await expect(desk.getByRole("option", { selected: true })).not.toContainText("and close");
  await field(desk).press("ArrowDown");
  await expect(desk.getByRole("option", { selected: true })).toContainText("Save and close");
  await field(desk).press("Escape");
  await expect(text).toBeFocused();
  await page.keyboard.type("!");
  await expect(text).toHaveText("h!ello");

  await open(page, desk);
  await field(desk).fill("save");
  await page.keyboard.press("Enter");
  await expect(first.locator("output")).toHaveText("Saved");
  await expect(second.locator("output")).toHaveText("Unsaved");
  await button(desk, "Commands").click();
  await expect(action(desk, "Go to line")).toBeVisible();
  await action(desk, "Focus two.txt").click();
  await expect(second.locator(".cm-content")).toBeFocused();
});

test("a standalone terminal presents its own and its child's commands", async ({ page }) => {
  await page.goto("/?image=term");
  const term = app(page);
  await expect(term.locator(".xterm-rows")).toContainText("#");
  await term.locator(".xterm-helper-textarea").focus();
  await open(page, term);
  await expect(action(term, "Clear scrollback")).toBeVisible();
  await expect(term.getByRole("option", { name: "Terminal", exact: true })).toHaveCount(0);
  await field(term).press("Escape");
  await shell_command(page, term, "edit notes.txt");
  const editor = term.frameLocator(".shell-view iframe");
  await editor.locator(".cm-content").fill("test");
  await open(page, term);
  await expect(action(term, "Return to shell")).toBeVisible();
  await expect(action(term, "Clear scrollback")).toHaveCount(0);
  await action(term, "Save and close").click();
  await expect(term.locator(".shell-view")).toHaveCount(0);
});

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

test("Edit keeps the selection through multi-cursor commands and history", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  await shell_command(page, nested(desk, "Terminal"), "echo 'aa / aa' > two.txt; edit two.txt");
  const text = nested(desk, "two.txt").locator(".cm-content");
  await expect(text).toContainText("aa / aa");
  await text.press("Control+Home");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await choose_command(desk, "Select all occurrences");
  await expect(text).toBeFocused();
  await page.keyboard.type("b");
  await expect(text).toContainText("b / b");
  await choose_command(desk, "Undo");
  await expect(text).toContainText("aa / aa");
  await choose_command(desk, "Redo");
  await expect(text).toContainText("b / b");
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

test("an app that finishes loading leaves an open command menu alone", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  await shell_command(page, nested(desk, "Terminal"), "clear; sleep 1; files & sleep 4; processes &");
  await button(desk, "Commands").click();
  await field(desk).pressSequentially("edi");
  for (const name of ["Files", "Processes"]) {
    const view = nested(desk, name);
    await expect(view.locator("body")).toBeAttached();
    await page.waitForTimeout(600);
    await expect(field(desk)).toBeFocused();
    await expect(field(desk)).toHaveValue("edi");
  }
  await page.keyboard.type("t");
  await expect(field(desk)).toHaveValue("edit");
  // An app nobody has used yet still gets the first click.
  const path = nested(desk, "Processes").getByRole("searchbox").or(
    nested(desk, "Processes").getByRole("textbox"),
  );
  await path.first().click();
  await expect(field(desk)).toHaveCount(0);
  await expect(path.first()).toBeFocused();
});

test("clicking back into a pane dismisses commands without reclaiming focus", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  await shell_command(page, nested(desk, "Terminal"), "files");
  const files = nested(desk, "Files");
  const directory = files.getByRole("textbox", { name: "Directory" });
  await expect(directory).toBeVisible();
  await button(desk, "Commands").click();
  await expect(field(desk)).toBeFocused();
  await directory.click({ position: { x: 12, y: 10 } });
  await expect(field(desk)).toHaveCount(0, { timeout: 2500 });
  await expect(directory).toBeFocused();
});
