// SPDX-License-Identifier: MIT
import { readFile } from "node:fs/promises";
import { test, expect, app, nested, check_shell, shell_command } from "./guest.mjs";

async function start(page, command) {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  await shell_command(page, nested(desk, "Terminal"), command);
  return desk;
}
const row = (frame, name) => frame.getByRole("option", { name, exact: true });

test("create and rename without overwriting, then open a new file in Edit", async ({ page }) => {
  const desk = await start(page, "files");
  const files = nested(desk, "Files");
  const add = files.getByRole("button", { name: "Add", exact: true });
  const field = files.locator(".inline-name");
  await add.click();
  await files.getByRole("menuitem", { name: "New folder" }).click();
  await field.fill("notes.txt");
  await field.press("Enter");
  await expect(files.locator("output")).toContainText("exists");
  await field.fill("new folder");
  await field.press("Enter");
  await expect(row(files, "new folder")).toHaveAttribute("aria-selected", "true");
  await files.getByRole("listbox").press("F2");
  await field.fill("Projects");
  await field.press("Enter");
  await expect(row(files, "Projects")).toBeVisible();
  await expect(row(files, "new folder")).toHaveCount(0);
  await add.click();
  await files.getByRole("menuitem", { name: "New file" }).click();
  await field.fill("report #1.md");
  await field.press("Enter");
  await expect(row(files, "report #1.md")).toBeVisible();
  await expect(nested(desk, "report #1.md").locator(".cm-content")).toBeVisible();
});

test("download a selection as tar, cancel then delete without following symlinks", async ({
  page,
}) => {
  const desk = await start(
    page,
    "mkdir out; echo project > out/message; ln -s ../notes.txt out/link; echo extra > ./-extra; files",
  );
  const files = nested(desk, "Files");
  const menu = files.getByRole("menu");
  await row(files, "out").click({ modifiers: ["Control"] });
  await row(files, "-extra").click({ modifiers: ["Control"] });
  await row(files, "-extra").click({ button: "right" });
  await expect(menu.getByRole("menuitem", { name: /Rename/ })).toHaveCount(0);
  const pending = page.waitForEvent("download");
  await menu.getByText("Download").click();
  const download = await pending;
  expect(download.suggestedFilename()).toMatch(/\.tar$/);
  const archive = (await readFile(await download.path())).toString("latin1");
  expect(archive).toContain("out/message");
  expect(archive).toContain("project\n");
  expect(archive).toContain("-extra");
  const list = files.getByRole("listbox");
  await list.press("Delete");
  const decision = files.locator(".decision");
  await expect(decision).toContainText("delete 2 items");
  await expect(decision.getByText("Cancel")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(row(files, "out")).toBeVisible();
  await list.press("Delete");
  await decision.getByText("Delete", { exact: true }).click();
  await expect(row(files, "out")).toHaveCount(0);
  await expect(row(files, "-extra")).toHaveCount(0);
  await expect(row(files, "notes.txt")).toBeVisible();
});

test("deleting a folder never follows a nested bind mount", async ({ page }) => {
  const desk = await start(
    page,
    "mkdir -p outer/mounted protected; touch protected/kept; mount -o bind protected outer/mounted && files",
  );
  const files = nested(desk, "Files");
  await row(files, "outer").click({ button: "right" });
  await files.getByRole("menuitem", { name: /^Delete/ }).click();
  await files.locator(".decision").getByText("Delete", { exact: true }).click();
  await expect(files.locator("output")).toContainText("Cannot delete a mount point");
  await row(files, "protected").dblclick();
  await expect(row(files, "kept")).toBeVisible();
});

test("inspect and end the intended guest job even across polls", async ({ page }) => {
  const desk = await start(page, "sleep 127 & processes");
  const proc = nested(desk, "Processes");
  const search = proc.getByRole("searchbox");
  await expect(proc.locator("tbody")).toContainText("sleep");
  await search.fill("sleep 127");
  const job = proc.getByRole("button", { name: "sleep", exact: true });
  await job.click();
  const panel = proc.locator("aside");
  await expect(panel).toContainText("sleep 127");
  await expect(panel).toContainText("/root");
  await expect(panel).toContainText("/dev/pts/");
  const key = await proc.locator("tbody tr").getAttribute("data-key");
  expect(
    await proc.locator("body").evaluate(async (_, key) => {
      const response = await fetch("/end", {
        method: "POST",
        body: key.split(":")[0] + ":99999999",
      });
      return response.status;
    }, key),
  ).toBe(409);
  await expect(proc.locator("tbody")).toContainText("%");
  await expect(job).toBeFocused();
  await panel.getByText("End process").click();
  const decision = proc.locator(".decision");
  await decision.getByText("Cancel").click();
  await expect(job).toBeVisible();
  await panel.getByText("End process").click();
  await decision.getByText("End process").click();
  await expect(job).toHaveCount(0);
  await expect(panel).toBeHidden();
  await search.fill("");
  await proc.locator("tbody tr").first().click();
  await expect(panel).toBeVisible();
  await expect(panel.getByText("End process")).toBeHidden();
});

test("a stale confirmation cannot remove a replacement file", async ({ page }) => {
  const desk = await start(page, "files");
  const files = nested(desk, "Files");
  await row(files, "notes.txt").click({ button: "right" });
  await files.getByRole("menuitem", { name: /^Delete/ }).click();
  const decision = files.locator(".decision");
  await expect(decision).toBeVisible();
  // Simulate a second writer while the user is reading the confirmation.
  const results = await decision.evaluate(async () => {
    const listing = await (await fetch("/list")).text();
    const entry = listing.split("\n").find((line) => line.endsWith("\tnotes.txt"));
    const identity = entry.split("\t")[4];
    const post = async (path, body) => (await fetch(path, { method: "POST", body })).status;
    return [
      await post("/rename", "notes.txt\n" + identity + "\nold.txt"),
      await post("/create", "notes.txt"),
    ];
  });
  expect(results).toEqual([200, 200]);
  await decision.getByText("Delete", { exact: true }).click();
  await expect(files.locator("output")).toContainText("Item changed");
  await expect(row(files, "notes.txt")).toBeVisible();
  await expect(row(files, "old.txt")).toBeVisible();
});

test("rename stays in the row and cancels on blur or Escape", async ({ page }) => {
  const desk = await start(page, "files");
  const files = nested(desk, "Files");
  const list = files.getByRole("listbox");
  const file = row(files, "notes.txt");
  await file.click({ button: "right" });
  await files.getByText("Rename", { exact: true }).click();
  const name = file.locator("input");
  await expect(name).toBeFocused();
  expect(await name.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe(
    "notes",
  );
  await name.fill("not saved");
  const path = files.getByRole("textbox", { name: "Directory" });
  await path.click();
  await expect(name).toHaveCount(0);
  await expect(path).toBeFocused();
  await expect(file).toBeVisible();
  await file.click({ button: "right" });
  await files.getByText("Rename", { exact: true }).click();
  await name.press("Escape");
  await expect(list).toBeFocused();
  await expect(file).toBeVisible();
});

test("selection previews locally and Open uses the configured handler", async ({ page }) => {
  const desk = await start(
    page,
    "mkdir -p ~/.config; printf '[Default Applications]\\ntext/plain=land.low.Edit.desktop;\\n' > ~/.config/mimeapps.list; echo draft > 'test #1.txt'; files",
  );
  const files = nested(desk, "Files");
  const target = row(files, "test #1.txt");
  const toggle = files.getByRole("button", { name: "Preview pane" });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await target.click();
  await expect(target).toHaveAttribute("aria-selected", "true");
  await expect(files.locator("iframe")).toHaveCount(0);
  await toggle.click();
  const preview = nested(files, "test #1.txt");
  await expect(preview.locator("pre")).toHaveText("draft");
  const bar_height = (pane) => pane.locator("footer.bar").evaluate((bar) => bar.offsetHeight);
  const height = await bar_height(files);
  expect(await bar_height(preview)).toBe(height);
  await row(files, "notes.txt").click();
  await expect(nested(files, "notes.txt").locator("pre")).toBeVisible();
  await toggle.click();
  await expect(files.locator("iframe")).toHaveCount(0);
  await target.dblclick();
  const editor = nested(desk, "test #1.txt").locator(".cm-content");
  await expect(editor).toContainText("draft");
  expect(await bar_height(nested(desk, "test #1.txt"))).toBe(height);
  await expect(files.locator("iframe")).toHaveCount(0);
  await desk.locator("article").last().getByRole("button", { name: "Close pane" }).click();
  await expect(editor).toHaveCount(0);
  await target.click({ button: "right" });
  await files.getByRole("menuitem").first().click();
  await expect(editor).toContainText("draft");
});
