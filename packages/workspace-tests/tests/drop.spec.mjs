// SPDX-License-Identifier: MIT
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { test, expect, app, nested, check_shell, shell_command } from "./guest.mjs";

async function start(page, command = "files", title = "Files") {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  await shell_command(page, nested(desk, "Terminal"), command);
  const files = nested(desk, title);
  await expect(row(files, "notes.txt")).toBeVisible();
  return { desk, files };
}
const row = (frame, name) => frame.getByRole("option", { name, exact: true });
const file = (name, buffer) => ({ name, mimeType: "application/octet-stream", buffer });

test("imports are binary safe and a conflicting drop leaves the original intact", async ({
  page,
}) => {
  const { files } = await start(page);
  const list = files.getByRole("listbox");
  const name = "- 100% #.dat";
  const bytes = Buffer.alloc(1024 * 1024 + 19, 0xaa);
  bytes[0] = 0;
  bytes[bytes.length - 1] = 0xff;
  await list.drop({ files: [file(name, bytes), file("empty", Buffer.alloc(0))] });
  await expect(row(files, "empty")).toContainText("0 B");
  await expect(row(files, name)).toContainText("1 MiB");
  await list.drop({ files: file(name, Buffer.from("collision")) });
  await expect(files.locator("output")).toContainText("already exists");
  await row(files, name).click({ button: "right" });
  const pending = page.waitForEvent("download");
  await files.getByRole("menuitem", { name: "Download" }).click();
  const download = await pending;
  // Firefox substitutes an underscore for a percent sign in a download.
  expect(download.suggestedFilename()).toMatch(/^- 100[%_] #\.dat$/);
  expect((await readFile(await download.path())).equals(bytes)).toBe(true);
});

test("a large file on disk is imported whole", async ({ page }, info) => {
  const { files } = await start(page);
  // Pieces that differ show one sent twice or in the wrong place.
  const bytes = randomBytes(3 * 1024 * 1024 + 7);
  const path = info.outputPath("large.bin");
  await writeFile(path, bytes);
  await files.locator("#import").setInputFiles(path);
  await expect(files.locator("output")).toHaveText("Copied large.bin");
  await row(files, "large.bin").click({ button: "right" });
  const pending = page.waitForEvent("download");
  await files.getByRole("menuitem", { name: "Download" }).click();
  expect((await readFile(await (await pending).path())).equals(bytes)).toBe(true);
});

test("a native project drop preserves its root, subdirectories and files", async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName !== "chromium", "A native directory drag needs Chromium's input driver");
  const { files } = await start(page);
  const path = info.outputPath("project");
  await mkdir(path + "/src", { recursive: true });
  await mkdir(path + "/empty");
  await writeFile(path + "/src/hello.txt", "from the desktop");
  const box = await files.getByRole("listbox").boundingBox();
  const driver = await page.context().newCDPSession(page);
  for (const type of ["dragEnter", "dragOver", "drop"])
    await driver.send("Input.dispatchDragEvent", {
      type,
      x: box.x + 80,
      y: box.y + 180,
      data: { items: [], files: [path], dragOperationsMask: 1 },
    });
  await driver.detach();
  await row(files, "project").dblclick();
  await expect(row(files, "empty")).toBeVisible();
  await row(files, "src").dblclick();
  await files.getByRole("button", { name: "Preview pane" }).click();
  await row(files, "hello.txt").click();
  await expect(nested(files, "hello.txt").locator("pre")).toHaveText("from the desktop");
});

async function drag(page, source, destination, finish = "drop") {
  const box = await source.boundingBox(),
    to = await destination.boundingBox();
  await page.mouse.move(box.x + 50, box.y + 13);
  await page.mouse.down();
  await page.mouse.move(box.x + 64, box.y + 13, { steps: 3 });
  const y = to.y + Math.min(170, to.height / 2);
  await page.mouse.move(to.x + Math.min(to.width / 2, 70), y, { steps: 16 });
  await expect(destination).toHaveAttribute("data-drop", "");
  if (finish === "cancel") await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(destination).not.toHaveAttribute("data-drop", "");
}

test("cancel, copy and move between live Files panes and into a folder", async ({ page }) => {
  const { files, desk } = await start(page, "mkdir out; echo hello > a; echo copy > b; files");
  await row(files, "out").click({ button: "right" });
  await files.getByRole("menuitem", { name: "Open" }).click();
  const other = nested(desk, "/root/out");
  const target = other.getByRole("listbox");
  await expect(target).toHaveAttribute("aria-busy", "false");
  await target.click({ trial: true });
  await drag(page, row(files, "a"), target, "cancel");
  await expect(row(files, "a")).toBeVisible();
  await expect(other.getByRole("option")).toHaveCount(0);
  await drag(page, row(files, "a"), target);
  await expect(row(other, "a")).toBeVisible();
  await expect(row(files, "a")).toHaveCount(0);
  await page.keyboard.down("Control");
  await drag(page, row(files, "b"), target);
  await page.keyboard.up("Control");
  await expect(row(other, "b")).toBeVisible();
  await expect(row(files, "b")).toBeVisible();
  await drag(page, row(files, "b"), target);
  await expect(other.locator("output")).toContainText("already exists");
  await expect(row(files, "b")).toBeVisible();
  await page.keyboard.down("Control");
  await drag(page, row(files, "guide"), target);
  await page.keyboard.up("Control");
  await expect(row(other, "guide")).toBeVisible();
  await expect(row(files, "guide")).toBeVisible();
  await drag(page, row(files, "notes.txt"), row(files, "out"));
  await expect(row(files, "notes.txt")).toHaveCount(0);
  await row(files, "out").dblclick();
  await expect(row(files, "notes.txt")).toBeVisible();
});

test("Files moves image files and populated folders, including back to their parent", async ({
  page,
}) => {
  const { files } = await start(page, "mkdir out; files");
  for (const name of ["README.md", "guide"]) {
    await drag(page, row(files, name), row(files, "out"));
    await expect(row(files, name)).toHaveCount(0);
  }
  await row(files, "out").dblclick();
  await expect(files.getByRole("textbox", { name: "Directory" })).toHaveValue("/root/out");
  await expect(row(files, "README.md")).toBeVisible();
  await row(files, "guide").dblclick();
  await expect(row(files, "Files.md")).toBeVisible();
  await files.getByRole("button", { name: "Parent directory" }).click();
  await expect(row(files, "README.md")).toBeVisible();
  await files.getByRole("listbox").drop({ files: file("back.txt", Buffer.from("hello")) });
  await expect(row(files, "back.txt")).toBeVisible();
  const parent = files.getByRole("button", { name: "Parent directory" });
  await drag(page, row(files, "back.txt"), parent);
  await expect(row(files, "back.txt")).toHaveCount(0);
  await parent.click();
  await expect(row(files, "back.txt")).toBeVisible();
});

test("a drop across filesystems copies and keeps the original", async ({ page }) => {
  const { files } = await start(page, "mkdir out; mount -t tmpfs tmpfs out && files");
  await drag(page, row(files, "README.md"), row(files, "out"));
  await expect(files.locator("output")).toContainText("Original kept");
  await expect(row(files, "README.md")).toBeVisible();
  await row(files, "out").dblclick();
  await expect(files.getByRole("textbox", { name: "Directory" })).toHaveValue("/root/out");
  await expect(row(files, "README.md")).toBeVisible();
});

test("a folder that can't be copied whole leaves nothing behind", async ({ page }) => {
  const { files } = await start(
    page,
    "mkdir out big; mount -t tmpfs tmpfs out; head -c 3000000 /dev/zero > big/file; ulimit -f 100; files",
  );
  await drag(page, row(files, "big"), row(files, "out"));
  await expect(files.locator("output")).toHaveClass(/error/);
  await expect(row(files, "big")).toBeVisible();
  await row(files, "out").dblclick();
  await expect(files.getByRole("textbox", { name: "Directory" })).toHaveValue("/root/out");
  await expect(files.getByRole("listbox")).toHaveAttribute("aria-busy", "false");
  await expect(files.getByRole("option")).toHaveCount(0);
});

test("a selection can shrink, toggle and move across panes without losing a conflicting item", async ({
  page,
}) => {
  const { files, desk } = await start(
    page,
    "mkdir out; touch a b c d; echo original > out/b; files",
  );
  await row(files, "out").click({ button: "right" });
  await files.getByRole("menuitem", { name: "Open" }).click();
  const other = nested(desk, "/root/out");
  await expect(row(other, "b")).toContainText("9 B");
  const list = files.getByRole("listbox");
  const selected = files.getByRole("option", { selected: true });
  await row(files, "a").click({ modifiers: ["Control"] });
  await expect(selected).toHaveCount(1);
  await row(files, "d").click({ modifiers: ["Shift"] });
  await expect(selected).toHaveCount(4);
  await list.press("Shift+ArrowUp");
  await expect(selected).toHaveCount(3);
  await row(files, "c").click({ modifiers: ["Control"] });
  await expect(selected).toHaveCount(2);
  await row(files, "d").click({ modifiers: ["Meta"] });
  await expect(selected).toHaveCount(3);
  await expect(files.locator("iframe")).toHaveCount(0);
  await drag(page, row(files, "a"), other.getByRole("listbox"), "cancel");
  await expect(selected).toHaveCount(3);
  await drag(page, row(files, "a"), other.getByRole("listbox"));
  await expect(other.locator("output")).toContainText("already exists");
  await expect(row(other, "a")).toBeVisible();
  await expect(row(other, "d")).toBeVisible();
  await expect(row(other, "b")).toContainText("9 B");
  await expect(row(files, "a")).toHaveCount(0);
  await expect(row(files, "d")).toHaveCount(0);
  await expect(row(files, "b")).toContainText("0 B");
  await expect(row(files, "c")).toBeVisible();
});

test("copy a range to a folder without changing the preview", async ({ page }) => {
  await page.setViewportSize({ width: 1520, height: 700 });
  const { files } = await start(page, "mkdir out; echo first > a.txt; touch b c; files");
  const pane = nested(files, "a.txt");
  await files.getByRole("button", { name: "Preview pane" }).click();
  await row(files, "a.txt").click();
  await expect(pane.locator("pre")).toContainText("first");
  await row(files, "c").click({ modifiers: ["Shift"] });
  await expect(files.locator("output")).toHaveText("3 selected");
  await page.keyboard.down("Control");
  await drag(page, row(files, "b"), row(files, "out"));
  await page.keyboard.up("Control");
  await expect(files.locator("output")).toHaveText("3 copied");
  await expect(pane.locator("pre")).toContainText("first");
  await expect(row(files, "b")).toBeVisible();
  await row(files, "out").dblclick();
  await expect(files.getByRole("option")).toHaveCount(3);
  await files.getByRole("listbox").press("Control+a");
  await expect(files.getByRole("option", { selected: true })).toHaveCount(3);
  await page.keyboard.press("Escape");
  await expect(files.getByRole("option", { selected: true })).toHaveCount(1);
});
