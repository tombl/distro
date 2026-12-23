// SPDX-License-Identifier: MIT
import { expect, test as base } from "@playwright/test";
export { expect };

export const button = (app, name) => app.getByRole("button", { name, exact: true });
export const note = (frame) => frame.getByRole("textbox", { name: "Note" });
export const app = (page) =>
  page.frameLocator('main > lowland-view > iframe[title="Guest session"]');
export const nested = (parent, title) => parent.frameLocator(`iframe[title="${title}"]`);

export const test = base.extend({
  page: async ({ page }, use, info) => {
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    await use(page);
    if (info.status !== info.expectedStatus && errors.length)
      await info.attach("guest log", { body: errors.join("\n"), contentType: "text/plain" });
  },
});

export async function expect_blank_note(field) {
  await expect(field).toBeEditable();
  await expect(field).toHaveValue("");
}

export async function choose_command(desk, label) {
  await button(desk, "Commands").click();
  await desk.getByRole("combobox", { name: "Search commands" }).fill(label);
  await desk.getByRole("option").filter({ hasText: label }).click();
}

export async function check_shell(page, parent) {
  const term = nested(parent, "Terminal");
  const screen = term.locator(".xterm-rows");
  await expect(screen).toContainText("#", { timeout: 45_000 });
  await term.locator(".xterm-helper-textarea").focus();
  await page.keyboard.type("test -f notes.txt && tty");
  await page.keyboard.press("Enter");
  await expect(screen).toContainText("/dev/pts/");
}

export async function shell_command(page, term, command) {
  await term.locator(".xterm-helper-textarea").focus();
  await page.keyboard.type(command);
  await page.keyboard.press("Enter");
}
