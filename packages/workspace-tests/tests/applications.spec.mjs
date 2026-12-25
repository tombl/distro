// SPDX-License-Identifier: MIT
import { test, expect, app, button, nested, check_shell, shell_command } from "./guest.mjs";

test("a package can add and remove a launcher without reloading the workspace", async ({
  page,
}) => {
  await page.goto("/");
  const desk = app(page);
  const term = nested(desk, "Terminal");
  await check_shell(page, desk);
  const apps = desk.getByRole("group", { name: "Applications" });
  const search = desk.getByRole("combobox");
  await page.keyboard.press("Control+Shift+Space");
  await expect(search).toBeFocused();
  await expect(apps.getByRole("option")).toHaveText(["Edit", "Files", "Packages", "Preview", "Processes", "Terminal"]);
  await search.press("Escape");
  await expect(term.locator(".xterm-helper-textarea")).toBeFocused();

  const file = "/usr/share/applications/example.Monitor.desktop";
  await shell_command(
    page,
    term,
    "printf '[Desktop Entry]\\nType=Application\\nName=Monitor\\nExec=processes\\n' > " +
      file +
      " && echo ready-$((3+7))",
  );
  await expect(term.locator(".xterm-rows")).toContainText("ready-10");
  await button(desk, "Commands").click();
  await expect(apps.getByRole("option")).toHaveText(["Edit", "Files", "Monitor", "Packages", "Preview", "Processes", "Terminal"]);
  await search.fill("monitor");
  await expect(apps.getByRole("option", { selected: true })).toHaveText("Monitor");
  await search.press("Enter");
  await expect(nested(desk, "Processes").locator("tbody tr").first()).toBeVisible();
  await button(desk.locator("article.active"), "Close pane").click();
  await expect(term.locator(".xterm-helper-textarea")).toBeFocused();
  await shell_command(page, term, "rm " + file + " && echo gone-$((5+6))");
  await expect(term.locator(".xterm-rows")).toContainText("gone-11");
  await button(desk, "Commands").click();
  await expect(apps.getByRole("option")).toHaveText(["Edit", "Files", "Packages", "Preview", "Processes", "Terminal"]);
});

test("xdg-open honours a hidden file handler and passes a literal path", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  const term = nested(desk, "Terminal");
  await check_shell(page, desk);
  await shell_command(
    page,
    term,
    "mkdir -p /root/.config; printf '[Default Applications]\\ntext/plain=missing.desktop;land.low.Edit.desktop;\\n' > /root/.config/mimeapps.list",
  );
  await shell_command(
    page,
    term,
    "echo original > 'a $(touch ran).txt'; xdg-open 'a $(touch ran).txt'; test ! -e ran && echo back-$((3+9))",
  );
  const text = nested(desk, "a $(touch ran).txt").locator(".cm-content");
  await expect(text).toContainText("original");
  await text.fill("changed");
  await page.keyboard.press("Control+Enter");
  await expect(term.locator(".xterm-rows")).toContainText("back-12");
  await shell_command(page, term, "rm /root/.config/mimeapps.list; open 'a $(touch ran).txt'");
  await expect(nested(desk, "a $(touch ran).txt").locator("pre")).toHaveText("changed");
});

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
