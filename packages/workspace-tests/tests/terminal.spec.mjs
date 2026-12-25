// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";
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

test("narrowing the terminal loses no text", async ({ page }) => {
  const resize = async (width) => {
    const before = await rows.locator("> div").first().evaluate((row) => row.clientWidth);
    await page.setViewportSize({ width, height: 500 });
    await expect
      .poll(() => rows.locator("> div").first().evaluate((row) => row.clientWidth))
      .not.toBe(before);
  };
  await page.setViewportSize({ width: 900, height: 500 });
  await page.goto("/?image=term");
  const term = app(page);
  const rows = term.locator(".xterm-rows");
  await expect(rows).toContainText("#");

  // Output that has not ended its line yet.
  const output = Array.from({ length: 20 }, (_, n) => `w${n + 1}-`).join("");
  await shell_command(page, term, "clear; printf w%s- $(seq 20); read x");
  await expect(rows).toContainText(output);
  await resize(400);
  await expect(rows).toContainText(output);
  await page.keyboard.press("Enter");

  // The shell redraws the command being typed, but not the lines above it.
  await resize(900);
  await shell_command(page, term, "clear; echo above-$((4+5))");
  await expect(rows).toContainText("above-9");
  await page.keyboard.type(`echo ${output}`);
  await expect(rows).toContainText(output);
  await resize(400);
  await page.keyboard.type("end");
  await expect(rows).toContainText(output + "end");
  await expect(rows).toContainText("above-9");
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

test("terminal copies with Shift, interrupts without it and follows links", async ({
  page,
  context,
}) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  const rows = term.locator(".xterm-rows");
  // xterm's selection layer covers its rows, so clicks are forced through it.
  const line = (text) => rows.locator(":scope > div").filter({ hasText: text }).last();
  await shell_command(page, term, "clear; echo copied-$((6*7)); echo http://localhost:39214/page");
  await expect(line("copied-42")).toBeVisible();
  await line("copied-42").dblclick({ position: { x: 20, y: 8 }, force: true });
  await page.keyboard.press("Control+Shift+C");
  await page.keyboard.type("echo pasted:");
  await page.keyboard.press("Control+Shift+V");
  await page.keyboard.press("Enter");
  await expect(line(/^pasted:copied-42/)).toBeVisible();

  // The shell drops a Ctrl+C that comes before the command has started.
  await shell_command(page, term, "sh -c 'echo ready-$((2+3)); exec sleep 60'");
  await expect(rows).toContainText("ready-5");
  await line("copied-42").dblclick({ position: { x: 20, y: 8 }, force: true });
  await page.keyboard.press("Control+c");
  await shell_command(page, term, "echo status-$?");
  await expect(rows).toContainText("status-130");

  const link = rows.locator(":scope > div").filter({ hasText: /^http:/ });
  await link.click({ position: { x: 40, y: 8 }, force: true });
  expect(context.pages()).toHaveLength(1);
  const requested = context.waitForEvent("request", (request) => request.url().endsWith("/page"));
  await link.click({ position: { x: 40, y: 8 }, force: true, modifiers: ["Control"] });
  expect((await requested).url()).toContain("39214");
  await expect.poll(() => context.pages().length).toBe(2);
});

test("a long paste reaches the program whole", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  await shell_command(page, term, "stty -echo; head -n 8000 | sha256sum; stty echo");
  const text = Array.from({ length: 8000 }, (_, n) => String(n).padStart(49, "x") + "\n").join("");
  await term.locator(".xterm-helper-textarea").evaluate((input, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    const event = new ClipboardEvent("paste", { bubbles: true });
    // Firefox leaves the text out of an event constructed with clipboardData.
    Object.defineProperty(event, "clipboardData", { value: clipboardData });
    input.dispatchEvent(event);
  }, text);
  const sum = createHash("sha256").update(text).digest("hex");
  await expect(term.locator(".xterm-rows")).toContainText(sum.slice(0, 32));
});

test("terminal searches its scrollback from a bar like Edit's", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  const bar = term.getByRole("search");
  await shell_command(page, term, "clear; seq 1 300 | sed 's/^/row-/'");
  await expect(term.locator(".xterm-rows")).toContainText("row-300");
  await expect(bar).toBeHidden();
  await page.keyboard.press("Control+Shift+F");
  const query = bar.getByRole("searchbox");
  await expect(query).toBeFocused();
  await page.keyboard.type("row-12");
  await expect(bar.locator("output")).toHaveText(/ of 11$/);
  await page.keyboard.type("5");
  await expect(bar.locator("output")).toHaveText("1 of 1");
  await expect(term.locator(".xterm-rows")).toContainText("row-125");
  await page.keyboard.type("x");
  await expect(bar.locator("output")).toHaveText("No matches");
  await page.keyboard.press("Escape");
  await expect(bar).toBeHidden();
  await expect(term.locator(".xterm-helper-textarea")).toBeFocused();
  await page.keyboard.type("echo back-$((4+5))");
  await page.keyboard.press("Enter");
  await expect(term.locator(".xterm-rows")).toContainText("back-9");
});
