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
  note,
  expect_blank_note,
} from "./guest.mjs";

test("workspace preserves live splits and zoom across phone widths", async ({ page }) => {
  await page.goto("/?image=workspace");
  const desk = app(page);
  await check_shell(page, desk);
  const picker = button(desk, "Panes");
  const visible = desk.locator("article:visible");
  const menu = desk.getByRole("menu");
  const choose = async (name) => {
    await picker.click();
    await menu.getByRole("menuitem", { name, exact: true }).click();
  };
  await shell_command(page, nested(desk, "Terminal"), "cd /tmp; notes &");
  await expect_blank_note(note(nested(desk, "Notes")));
  await shell_command(page, nested(desk, "Terminal"), "system &");
  await expect(visible).toHaveCount(3);
  await expect(desk.locator("nav .label")).toHaveText("tmp");
  const editor = note(nested(desk, "Notes"));
  await editor.fill("still editing");
  await choose("Notes •");
  await picker.click();
  await expect(menu.getByRole("menuitem")).toHaveCount(3);
  await picker.click();
  await expect(menu).toHaveCount(0);
  await choose_command(desk, "Maximise pane");
  await expect(visible).toHaveCount(1);
  await expect(editor).toBeVisible();
  await expect(desk.locator("nav")).toBeHidden();
  // Naming the workspace needs the bar back.
  await page.keyboard.press("Control+Shift+P");
  await desk.getByRole("combobox", { name: "Search commands" }).fill("Rename workspace");
  await page.keyboard.press("Enter");
  await expect(desk.getByRole("textbox", { name: "Workspace name" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(visible).toHaveCount(3);
  await choose_command(desk, "Maximise pane");
  await expect(visible).toHaveCount(1);
  await button(desk, "Restore layout").click();
  await expect(visible).toHaveCount(3);
  await page.setViewportSize({ width: 390, height: 740 });
  await expect(visible).toHaveCount(1);
  await picker.click();
  await expect(menu.getByRole("menuitem")).toHaveCount(3);
  await menu.getByRole("menuitem", { name: "System" }).click();
  await expect(editor).toBeHidden();
  await choose("Notes •");
  await expect(editor).toHaveValue("still editing");
  await page.setViewportSize({ width: 1120, height: 680 });
  await expect(visible).toHaveCount(3);
  await expect(desk.locator(".divider")).toHaveCount(2);
  await expect(editor).toHaveValue("still editing");
  await choose_command(desk, "Rename workspace");
  await desk.getByRole("textbox").fill("Work");
  await desk.getByRole("textbox").press("Enter");
  await expect(desk.locator(".label")).toHaveText("Work");
  await choose_command(desk, "Move to new workspace");
  await expect(desk.locator("nav section")).toHaveCount(2);
  await expect(editor).toHaveValue("still editing");
  await button(desk, "Work").click();
  await expect(visible).toHaveCount(2);
  const label = await button(desk, "Notes").boundingBox();
  await page.mouse.move(label.x + 10, label.y + 10);
  await page.mouse.down();
  await page.mouse.move(220, 100, { steps: 8 });
  await expect(desk.locator(".drop")).toBeVisible();
  await page.mouse.up();
  await expect(desk.locator(".drop")).toHaveCount(0);
  await expect(visible).toHaveCount(3);
  await expect(editor).toHaveValue("still editing");
});

test("closing a nested workspace asks about unsaved work inside it", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  await shell_command(page, nested(desk, "Terminal"), "workspace &");
  const inner = nested(desk, "Workspaces");
  await check_shell(page, inner);
  await shell_command(page, nested(inner, "Terminal"), "edit notes.txt &");
  const editor = nested(inner, "notes.txt");
  await editor.locator(".cm-content").click();
  await page.keyboard.type("unsaved");
  await button(inner, "New workspace").click();
  await expect(editor.locator("body")).toBeHidden();
  await button(desk.locator(":scope article.active"), "Close pane").click();
  await button(editor, "Discard").click();
  await expect(inner.locator(`iframe[title^="notes.txt"]`)).toHaveCount(0);
  await expect(inner.locator("article")).toHaveCount(2);
});

test("closing a terminal asks about unsaved work in what it runs", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  await shell_command(page, nested(desk, "Terminal"), "edit notes.txt");
  const editor = nested(desk, "notes.txt");
  await editor.locator(".cm-content").click();
  await page.keyboard.type("unsaved");
  const panes = desk.locator("article");
  await button(panes.first(), "Close pane").click();
  await button(editor, "Cancel").click();
  await expect(editor.locator(".cm-content")).toHaveText("unsaved");
  await button(desk, "Panes").click({ button: "right" });
  await desk.getByRole("menuitem", { name: "Close" }).click();
  await desk.locator(".decision").getByText("Close all", { exact: true }).click();
  await button(editor, "Discard").click();
  await expect(panes).toHaveCount(1);
  await button(panes, "Close pane").click();
  await expect(panes).toHaveCount(0);
});

test("workspace opens a separate tab on a phone and returns to the shell", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  await page.keyboard.type("notes &");
  await page.keyboard.press("Enter");
  await expect(note(nested(desk, "Notes"))).toBeVisible();
  await expect(desk.locator("nav section")).toHaveCount(2);
  const strip = desk.locator("nav");
  await expect.poll(() => strip.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await button(desk.locator(".selected"), "Close workspace").click();
  await expect(desk.locator("nav section")).toHaveCount(1);
  await expect(nested(desk, "Terminal").locator(".xterm-rows")).toContainText("/dev/pts/");
});

test("workspace cards keep the live documents and preview tab order before drop", async ({
  page,
}) => {
  await page.goto("/?image=workspace");
  const desk = app(page);
  await check_shell(page, desk);
  await page.keyboard.type("notes &");
  await page.keyboard.press("Enter");
  const editor = note(nested(desk, "Notes"));
  await editor.fill("unsaved in the card");
  const initialWidth = await editor.evaluate(() => innerWidth);
  const labels = desk.locator(".label");
  await button(desk, "New workspace").click();
  await expect(labels).toHaveCount(2);
  const shell = desk.frameLocator("article:not([hidden]) iframe");
  await expect(shell.locator(".xterm-rows")).toContainText("#");
  await labels.first().hover();
  await expect(desk.locator(".mini")).toHaveCount(2);
  await expect(editor).toHaveValue("unsaved in the card");
  expect(await editor.evaluate(() => innerWidth)).toBe(initialWidth);
  const first = await labels.first().boundingBox(),
    second = await labels.last().boundingBox();
  const reorder = async () => {
    await page.mouse.move(first.x + 20, first.y + 10);
    await page.mouse.down();
    await page.mouse.move(second.x + 40, first.y + 10, { steps: 8 });
    await expect.poll(async () => (await labels.last().boundingBox()).x).toBeLessThan(first.x + 3);
    await expect(labels).toHaveText(["Terminal", "Terminal 2"]);
  };
  await reorder();
  await page.keyboard.press("Escape");
  await expect(desk.locator(".carrying")).toHaveCount(0);
  await page.mouse.up();
  await expect(desk.locator(".mini")).toHaveCount(0);
  await expect
    .poll(async () => (await labels.last().boundingBox()).x)
    .toBeGreaterThan(second.x - 3);
  await reorder();
  await page.mouse.up();
  await expect(labels).toHaveText(["Terminal 2", "Terminal"]);
  await expect(labels.first()).toHaveAttribute("aria-pressed", "true");
  await expect(desk.locator("article:not([hidden]) iframe")).toBeFocused();
  await labels.last().hover();
  const card = desk.locator(".card");
  await expect(card).toBeVisible();
  await card.click();
  await expect(card).toBeHidden();
  await expect(editor).toHaveValue("unsaved in the card");
});

test("workspace frame focus traverses the terminal, editor and its controls", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const terminal = nested(desk, "Terminal");
  const term_title = desk.locator("article:has(iframe[title=Terminal]) .caption");
  const press = (key) => page.keyboard.press(key);
  await page.keyboard.type("edit draft.txt &");
  await press("Enter");
  const editor = nested(desk, "draft.txt");
  const field = editor.locator(".cm-content");
  const title = desk.locator('article:has(iframe[title="draft.txt"]) .caption');
  await expect(field).toBeEditable();
  await field.focus();
  await page.keyboard.type("Draft notes");
  await press("Home");
  await press("ArrowRight");
  await press("Escape");
  await press("Tab");
  await expect(button(editor, "Go to line")).toBeFocused();
  await press("Tab");
  await expect(button(editor, "Find")).toBeFocused();
  await press("Tab");
  await expect(button(editor, "Save")).toBeFocused();
  await press("Tab");
  await expect(title).toBeFocused();
  await press("ArrowLeft");
  await expect(term_title).toBeFocused();
  await press("Enter");
  await expect(terminal.locator(".xterm-helper-textarea")).toBeFocused();
  await press("Escape");
  await press("Tab");
  await expect(term_title).toBeFocused();
  await expect(desk.locator(".caption:focus-visible")).toHaveCount(1);
  await press("Space");
  await expect(title).toBeHidden();
  await expect(term_title).toBeFocused();
  await press("Space");
  await expect(title).toBeVisible();
  await press("ArrowRight");
  await expect(title).toBeFocused();
  await press("Enter");
  await expect(field).toBeFocused();
  await page.keyboard.type("!");
  await expect(field).toHaveText("D!raft notes");
});

test("workspace docks a split tab without reloading either half", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const terminal = nested(desk, "Terminal");
  await shell_command(page, terminal, "edit scratch.txt");
  const editor = nested(desk, "scratch.txt").locator(".cm-content");
  await expect(editor).toBeVisible();
  await editor.fill("A draft that only exists in this editor.");
  await button(desk, "New workspace").click();
  await expect(desk.locator("nav section")).toHaveCount(2);
  const second = desk.frameLocator("article:not([hidden]) iframe");
  await expect(second.locator(".xterm-rows")).toContainText("#");
  const tabs = desk.locator("nav section");
  const lift = async () => {
    const tab = await tabs.first().locator(".label").boundingBox();
    await page.mouse.move(tab.x + 50, tab.y + 12);
    await page.mouse.down();
    await page.mouse.move(520, 540, { steps: 12 });
    await expect(desk.locator(".drop")).toHaveCount(2);
  };
  await lift();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(tabs).toHaveCount(2);
  await lift();
  const boxes = async (sel) =>
    desk.locator(sel).evaluateAll((items) =>
      items.map((item) => {
        const { x, y, width, height } = item.getBoundingClientRect();
        return [x, y, width, height];
      }),
    );
  const stage = await desk.locator("main").boundingBox();
  await expect
    .poll(async () => (await boxes(".drop")).map((b) => b[3]))
    .toEqual(Array(2).fill((stage.height - 8) / 2));
  const expected = await boxes(".drop");
  await page.mouse.up();
  await expect(tabs).toHaveCount(1);
  await expect(editor).toHaveText("A draft that only exists in this editor.");
  await expect.poll(async () => (await boxes("article")).slice(0, 2)).toEqual(expected);
});

test("workspace pane drags are reversible across tabs and cards", async ({ page }) => {
  await page.goto("/?image=workspace");
  const desk = app(page);
  await check_shell(page, desk);
  await page.keyboard.type("notes &");
  await page.keyboard.press("Enter");
  const editor = note(nested(desk, "Notes"));
  await editor.fill("no reload");
  const notes = desk.locator("article:has(iframe[title=Notes])");
  const title = notes.locator(".caption");
  const tabs = desk.locator("nav section");
  const visible = desk.locator("article:visible");
  const move = (x, y) => page.mouse.move(x, y, { steps: 10 });
  const lift = async (handle) => {
    await expect(desk.locator("article[data-moving]")).toHaveCount(0);
    const r = await handle.boundingBox();
    await page.mouse.move(r.x + 60, r.y + 12);
    await page.mouse.down();
  };
  await button(desk, "New workspace").click();
  await expect(tabs).toHaveCount(2);
  await expect(
    desk.frameLocator("article:not([hidden]) iframe").locator(".xterm-rows"),
  ).toContainText("#");
  await tabs.first().locator(".label").click();
  await expect(visible).toHaveCount(2);
  const original = await notes.boundingBox();
  const bar = await desk.locator(".divider").boundingBox();
  await page.mouse.move(bar.x + bar.width / 2, 300);
  await page.mouse.down();
  await move(390, 300);
  await expect
    .poll(async () => (await notes.boundingBox()).width)
    .toBeGreaterThan(original.width + 100);
  // Cancellation should move both edges and the hit area as one boundary.
  await notes.evaluate((right, home) => {
    const bar = document.querySelector(".divider");
    const left = document.querySelector("article:not([hidden]):not(:has(iframe[title=Notes]))");
    window.checkGap = new Promise((resolve) => {
      function sample() {
        const gap = bar.getBoundingClientRect();
        if (
          !bar.isConnected ||
          Math.abs(left.getBoundingClientRect().right - gap.left) > 0.1 ||
          Math.abs(right.getBoundingClientRect().left - gap.right) > 0.1
        )
          return resolve(false);
        if (Math.abs(gap.left - home) < 0.1) return resolve(true);
        requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
    });
  }, bar.x);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect.poll(() => notes.boundingBox()).toEqual(original);
  expect(await notes.evaluate(() => window.checkGap)).toBe(true);
  const target = await tabs.last().boundingBox();
  await lift(title);
  await move(target.x + 50, 20);
  await expect(tabs.last()).toHaveClass(/destination/);
  await move(45, 300);
  await expect(desk.locator(".drop")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(desk.locator(".carrying")).toHaveCount(0);
  await page.mouse.up();
  await expect(tabs.first()).toHaveClass(/selected/);
  await expect.poll(() => notes.boundingBox()).toEqual(original);
  await lift(title);
  await move(target.x + 50, 20);
  await expect(tabs.last()).toHaveClass(/destination/);
  await move(50, 300);
  await page.mouse.up();
  await expect(tabs.last()).toHaveClass(/selected/);
  await expect(editor).toHaveValue("no reload");
  await expect.poll(async () => (await notes.boundingBox()).x).toBeLessThan(20);
  await tabs.first().locator(".label").click();
  await tabs.last().locator(".label").hover();
  await expect(notes).toHaveClass(/mini/);
  const mini = await notes.boundingBox();
  await page.mouse.move(mini.x + mini.width / 2, mini.y + mini.height / 2);
  await page.mouse.down();
  await move(1080, 350);
  await expect(desk.locator(".drop")).toBeVisible();
  await page.mouse.up();
  await expect(tabs.first()).toHaveClass(/selected/);
  await expect(visible).toHaveCount(2);
  await expect(editor).toHaveValue("no reload");
  await lift(title);
  await move(530, 340);
  await page.mouse.up();
  await expect.poll(() => notes.boundingBox()).toEqual(original);
  await lift(title);
  // Cross several competing targets before the previous one can settle.
  await move(30, 300);
  await expect(desk.locator(".drop")).toBeVisible();
  await move(1080, 300);
  await move(500, 95);
  await page.mouse.up();
  await expect(desk.locator(".divider.y")).toHaveCount(1);
  await expect.poll(async () => (await notes.boundingBox()).height).toBeLessThan(330);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await lift(title);
  await move(480, 18);
  await page.mouse.up();
  await expect(tabs).toHaveCount(3);
  expect(await notes.getAttribute("data-moving")).toBeNull();
  await expect(visible).toHaveCount(1);
  await expect(editor).toHaveValue("no reload");
});

test("closing the final shell offers a new terminal", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  await shell_command(page, nested(desk, "Terminal"), "exit");
  await expect(desk.locator("article")).toHaveCount(0);
  await expect(desk.getByRole("combobox", { name: "Search commands" })).toBeFocused();
  await expect(desk.getByRole("option", { selected: true })).toHaveText("New terminal");
  await page.keyboard.press("Enter");
  await expect(nested(desk, "Terminal").locator(".xterm-rows")).toContainText("#");
  await page.keyboard.type("echo fresh-$((2*7))");
  await page.keyboard.press("Enter");
  await expect(nested(desk, "Terminal").locator(".xterm-rows")).toContainText("fresh-14");
});

test("workspace rename and close-all stay in the strip", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  await shell_command(page, nested(desk, "Terminal"), "files");
  await expect(nested(desk, "Files").getByRole("listbox")).toBeVisible();
  const tab = desk.locator("nav section");
  const label = tab.locator(".label");
  const original = await label.innerText();
  await label.click({ button: "right" });
  await desk.getByRole("menuitem", { name: "Rename" }).click();
  const input = tab.getByRole("textbox");
  await input.fill("abandoned");
  await input.press("Escape");
  await expect(label).toHaveText(original);
  await label.click({ button: "right" });
  await desk.getByRole("menuitem", { name: "Close" }).click();
  const choice = desk.locator(".decision");
  await expect(choice).toContainText("Close all 2 panes");
  await choice.getByText("Cancel").click();
  await expect(desk.locator("article")).toHaveCount(2);
  await label.click({ button: "right" });
  await desk.getByRole("menuitem", { name: "Close" }).click();
  await choice.getByText("Close all", { exact: true }).click();
  await expect(desk.locator("article")).toHaveCount(0);
});

test("a new shell starts in the focused pane's folder", async ({ page }) => {
  await page.goto("/?image=workspace");
  const desk = app(page);
  await check_shell(page, desk);
  const prompt = (index) =>
    desk.locator("article iframe").nth(index).contentFrame().locator(".xterm-rows > div").first();
  const first = desk.locator("article iframe").first().contentFrame();
  await shell_command(page, first, 'mkdir "/tmp/two words%21"; cd "/tmp/two words%21"');
  await expect(desk.locator("nav .label")).toHaveText("two words%21");
  await button(desk, "New workspace").click();
  await expect(prompt(1)).toHaveText("/tmp/two words%21 #");
  // A folder that has gone must not stop the shell from opening.
  const second = desk.locator("article iframe").nth(1).contentFrame();
  await shell_command(page, second, 'rmdir "/tmp/two words%21" && echo gone-$((4+5))');
  await expect(second.locator(".xterm-rows")).toContainText("gone-9");
  await button(desk, "New workspace").click();
  await expect(prompt(2)).toHaveText("~ #");
});

test("a guest URL with no listener explains itself in the pane", async ({ page }) => {
  await page.goto("/?image=workspace");
  const desk = app(page);
  await check_shell(page, desk);
  await shell_command(page, nested(desk, "Terminal"), "view http://localhost:39214/ &");
  await expect(nested(desk, "http://localhost:39214/").locator("body")).toContainText(
    "Guest request failed",
  );
});

test("resizing the window reaches every pane without a ResizeObserver error", async ({
  page,
  context,
}) => {
  const errors = [];
  page.on("console", (message) => {
    if (message.text().startsWith("window error")) errors.push(message.text());
  });
  await context.addInitScript(() => {
    addEventListener("error", (event) => {
      if (event.message) console.log("window error", document.title, event.message);
    });
  });
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  await page.keyboard.press("Control+Shift+Enter");
  const rows = desk.locator("article:visible iframe").last().contentFrame().locator(".xterm-rows");
  await expect(rows).toContainText("#");
  const lines = () => rows.locator("> div").count();
  let before = await lines();
  for (const height of [500, 800, 600]) {
    await page.setViewportSize({ width: 1120, height });
    await expect.poll(lines).not.toBe(before);
    before = await lines();
  }
  expect(errors).toEqual([]);
});
