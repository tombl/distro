// SPDX-License-Identifier: MIT
import {
  test,
  expect,
  app,
  button,
  nested,
  check_shell,
  shell_command,
  note,
  expect_blank_note,
} from "./guest.mjs";

test("standalone terminal uses its local display for ordinary commands", async ({ page }) => {
  await page.goto("/?image=term");
  const term = app(page);
  await expect(term.locator(".xterm-rows")).toContainText("#");
  await shell_command(page, term, "notes; echo back-$((4+5))");
  await expect_blank_note(note(nested(term, "http://localhost:8081/notes/")));
  await button(term, "Return to shell").click();
  await expect(term.locator(".xterm-rows")).toContainText("back-9");
});

test("terminal owns a guest PTY, resizes it and returns a child status", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const first = nested(desk, "Terminal");
  const rows = first.locator(".xterm-rows");
  const size = async () => {
    await shell_command(page, first, "stty size");
    const count = await first.locator(".xterm-rows > div").count();
    await expect(rows).toContainText(new RegExp("size" + count + " [0-9]+"));
    return count;
  };
  const before = await size();
  await page.setViewportSize({ width: 1120, height: 900 });
  await expect.poll(() => first.locator(".xterm-rows > div").count()).toBeGreaterThan(before);
  await size();
  await shell_command(page, first, "sh -c 'echo ready-$((2+3)); exec sleep 60'");
  await expect(rows).toContainText("ready-5");
  await page.keyboard.press("Control+c");
  await shell_command(page, first, "echo interrupt-$?");
  await expect(rows).toContainText("interrupt-130");
  // Exercise several windows of output credit before sending the next command.
  await shell_command(page, first, "yes 123456789 | head -n 30000; echo drained-$((4+5))");
  await expect(rows).toContainText("drained-9", { timeout: 45000 });
  await shell_command(
    page,
    first,
    "cd /tmp; terminal sh -c 'pwd; read x; exit 17'; echo returned-$?",
  );
  const second = desk.locator('iframe[title="Terminal"]').last().contentFrame();
  await expect(desk.locator('iframe[title="Terminal"]')).toHaveCount(2);
  await expect(second.locator(".xterm-rows")).toContainText("/tmp");
  await shell_command(page, second, "done");
  await expect(desk.locator('iframe[title="Terminal"]')).toHaveCount(1);
  await expect(rows).toContainText("returned-17");
});

test("terminal titles follow the prompt directory and running programs", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  const term = desk.locator("article iframe").first().contentFrame();
  const rows = term.locator(".xterm-rows");
  await expect(rows.locator(":scope > div").first()).toHaveText("~ #", { timeout: 45_000 });
  // The theme applies before the terminal is ever focused.
  const paper = await term.locator("body").evaluate((el) => getComputedStyle(el).backgroundColor);
  await expect(term.locator(".xterm-viewport")).toHaveCSS("background-color", paper);
  await expect(term.locator(".xterm-scrollable-element")).toHaveCSS("background-color", paper);
  const caption = desk.locator("article .caption");
  await expect(caption).toContainText("Terminal");
  await shell_command(page, term, "cd /usr/share");
  await expect(caption).toContainText("share");
  await expect(caption).not.toContainText("Terminal");
  await shell_command(page, term, "printf '\\033]2;%s\\007' busy-title; sleep 60");
  await expect(caption).toContainText("busy-title");
  await page.keyboard.press("Control+c");
  await expect(caption).not.toContainText("busy-title");
  await expect(caption).toContainText("share");
  await shell_command(page, term, "cd");
  await expect(caption).toContainText("Terminal");
});
