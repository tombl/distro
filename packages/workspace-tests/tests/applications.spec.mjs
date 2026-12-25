// SPDX-License-Identifier: MIT
import { test, expect, app, button, nested, check_shell, shell_command } from "./guest.mjs";

test("Edit starts untitled and names a new file in the status bar", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  await button(desk, "Commands").click();
  await desk.getByRole("group", { name: "Applications" }).getByRole("option", { name: "Edit", exact: true }).click();
  const editor = desk.locator("article:visible iframe").last().contentFrame();
  await editor.locator(".cm-content").fill("let answer = 42");
  await editor.locator(".cm-content").press("Control+s");
  const input = editor.getByRole("textbox", { name: "Save as" });
  await input.fill("/etc/session");
  await input.press("Enter");
  await expect.poll(() => input.evaluate(el => el.validationMessage)).toContain("exists");
  await input.fill("answer.js");
  await input.press("Enter");
  await expect(editor.locator("output")).toContainText("Saved", {timeout: 4000});
  await expect(desk.locator("article:visible .caption").last()).toContainText("answer.js");
  await expect(editor.locator(".cm-line span").first()).toBeVisible();
  await desk.locator("article:visible .caption").last().getByRole("button", {name: "Close pane"}).click();
  const term = nested(desk, "Terminal");
  await shell_command(page, term, "cat answer.js");
  await expect(term.locator(".xterm-rows")).toContainText("let answer = 42");
});
