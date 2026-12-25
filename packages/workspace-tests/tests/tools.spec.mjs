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

test("workspace tools consume guest data and follow the system palette", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  await expect(term.locator("aside")).toHaveCount(0);
  const tool = desk.locator("article").last().frameLocator("iframe");
  await shell_command(
    page,
    term,
    "printf 'Name\\tCount\\n<one>\\t10\\ntwo\\t2\\n' | table; test ! -e /tmp/table.* && echo cleaned-$((11+22))",
  );
  const rows = tool.locator("tbody tr");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("<one>");
  await button(tool, "Count").click();
  await expect(rows.first()).toContainText("two");
  await expect(tool.getByRole("searchbox")).toHaveCount(0);
  await rows.last().locator("td").first().click();
  const palette = async () =>
    Promise.all(
      [desk.locator("body"), term.locator("body"), tool.locator("body")].map((el) =>
        el.evaluate((node) => getComputedStyle(node).backgroundColor),
      ),
    );
  const light = await palette();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect
    .poll(async () => (await palette()).every((color, i) => color !== light[i]))
    .toBe(true);
  await expect(rows.first()).toContainText("two");
  await expect(rows.last().locator("button")).toHaveAttribute("aria-pressed", "true");
  await button(desk.locator("article").last(), "Close pane").click();
  await expect(desk.locator("article")).toHaveCount(1);
  await expect(term.locator(".xterm-rows")).toContainText("cleaned-33");
  await shell_command(page, term, "processes");
  await expect(tool.locator("thead")).toContainText("PID");
  await expect(rows.first().locator("td").first()).toHaveText("1");
  await expect(tool.locator("tbody")).toContainText("httpd");
  await tool.getByRole("searchbox").fill("HTTPD");
  await expect(rows.first()).toContainText("httpd");
  await choose_command(desk, "Pause updates");
  await expect(button(tool, "Resume")).toBeVisible();
  await choose_command(desk, "Resume updates");
  await expect(button(tool, "Resume")).toBeHidden();
  await page.emulateMedia({ colorScheme: "light" });
  await expect.poll(palette).toEqual(light);
  await expect(tool.getByRole("searchbox")).toHaveValue("HTTPD");
  await expect(rows.first()).toContainText("httpd");
});

test("pick preserves pipe records and cancels without writing", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  const picker = nested(desk, "Pick");
  const filter = picker.getByRole("combobox");
  await shell_command(
    page,
    term,
    "picked=$(printf 'alpha\\nBeta file\\ngamma\\n' | pick); echo chose-\"$picked\"",
  );
  await expect(picker.getByRole("option")).toHaveCount(3);
  await page.keyboard.type("fi BE");
  await expect(filter).toBeFocused();
  await expect(filter).toHaveValue("fi BE");
  await expect(picker.getByRole("option")).toHaveCount(1);
  await filter.press("Enter");
  await expect(term.locator(".xterm-rows")).toContainText("chose-Beta file");
  await shell_command(page, term, "printf 'a\\0b\\nc\\0' | pick -0 | od -An -tx1");
  await expect(picker.getByRole("option")).toHaveCount(2);
  await filter.press("ArrowDown");
  await filter.press("Enter");
  await expect(term.locator(".xterm-rows")).toContainText("62 0a 63 00");
  await shell_command(page, term, "seq 5000 | pick >/tmp/out; echo status-$?-$(wc -c </tmp/out)");
  await expect(picker.getByRole("option").first()).toHaveAttribute("aria-setsize", "5000");
  const stripe = await picker
    .getByRole("option")
    .nth(1)
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  await picker.getByRole("listbox").evaluate((list) => {
    list.scrollTop = 301 * list.querySelector('[role="option"]').offsetHeight;
  });
  await expect(picker.getByRole("option", { name: "306", exact: true })).toHaveCSS(
    "background-color",
    stripe,
  );
  await filter.press("ArrowDown");
  await expect(picker.getByRole("option", { selected: true })).toBeInViewport();
  await expect(picker.locator("header output")).toHaveCount(0);
  await filter.fill("no matches");
  await expect(picker.getByRole("status")).toHaveText("No matches");
  await expect(filter).not.toHaveAttribute("aria-activedescendant", /.+/);
  await filter.press("Enter");
  await expect(picker.getByRole("button", { name: "Choose" })).toBeDisabled();
  await filter.fill("4999");
  await expect(picker.getByRole("option")).toHaveText("4999");
  await filter.press("Escape");
  await expect(filter).toHaveValue("");
  await filter.press("Escape");
  await expect(term.locator(".xterm-rows")).toContainText("status-1-0");
});

test("pick passes a filename to preview and leaves an empty pipe alone", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  const screen = term.locator(".xterm-rows");
  await shell_command(page, term, "pick </dev/null; echo empty-$?");
  await expect(screen).toContainText("empty-1");
  await expect(desk.locator("article")).toHaveCount(1);
  await shell_command(
    page,
    term,
    "echo sample-$((6*7)) > 'some data'; find . -type f -print0 | pick -0 | xargs -0 -r preview",
  );
  const picker = nested(desk, "Pick");
  const filter = picker.getByRole("combobox");
  await filter.fill("some data");
  await expect(picker.getByRole("option")).toHaveText("./some data");
  await filter.press("Enter");
  const reader = desk.locator('article:not(:has(iframe[title="Terminal"]))').frameLocator("iframe");
  await expect(reader.locator("pre")).toContainText("sample-42");
  await expect(desk.locator("article")).toHaveCount(2);
  await reader.locator("body").press("q");
  await expect(term.locator(".xterm-helper-textarea")).toBeFocused();
});

test("plot shows a live series before EOF and releases the pipe when closed", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  await shell_command(
    page,
    term,
    "(printf 't,in,out\\n1,2,3\\n2,3,4\\n'; sleep 3; echo 3,6,8) | plot; echo plotted-$((7*8))",
  );
  const plot = nested(desk, "Plot");
  const chart = plot.getByRole("slider");
  await expect(plot.locator("output")).toContainText("2 samples · Reading");
  await expect(chart).toHaveAttribute("aria-valuetext", "t 2, in 3, out 4");
  await expect(plot.locator("output")).toHaveText("3 samples");
  await expect
    .poll(() =>
      chart.evaluate((el) => {
        const pixels = el.getContext("2d").getImageData(0, 0, el.width, el.height).data;
        let colored = 0;
        for (let i = 0; i < pixels.length; i += 4)
          if (pixels[i + 3] > 100 && Math.abs(pixels[i] - pixels[i + 2]) > 60) colored++;
        return colored;
      }),
    )
    .toBeGreaterThan(100);
  await chart.press("ArrowLeft");
  await expect(chart).toHaveAttribute("aria-valuenow", "2");
  await chart.press("Home");
  await expect(chart).toHaveAttribute("aria-valuetext", "t 1, in 2, out 3");
  await chart.press("End");
  await expect(chart).toHaveAttribute("aria-valuetext", "t 3, in 6, out 8");
  await choose_command(desk, "Go to minimum value");
  await expect(chart).toHaveAttribute("aria-valuenow", "1");
  await choose_command(desk, "Go to maximum value");
  await expect(chart).toHaveAttribute("aria-valuenow", "3");
  await button(desk.locator("article").last(), "Close pane").click();
  await expect(term.locator(".xterm-rows")).toContainText("plotted-56");
  await shell_command(page, term, "printf '1 3\\n2 oops\\n' > data; plot data");
  await expect(nested(desk, "Plot · data").locator("output")).toContainText("Line 2");
});

test("files embeds the real preview and opens an adjacent editor in the selected directory", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1540, height: 830 });
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  await shell_command(
    page,
    term,
    "mkdir docs; echo '# Sample' > 'docs/- a% #.md'; touch docs/.secret; touch -t 200102030405 docs/old.txt; files; echo result-$(cat 'docs/- a% #.md')",
  );
  const files = nested(desk, "Files");
  const dir = files.getByRole("textbox", { name: "Directory" });
  await expect(dir).toHaveValue("/root");
  // A single click selects a folder. A double-click opens it like a file.
  const docs = files.getByRole("option", { name: "docs" });
  await docs.click();
  await expect(docs).toHaveAttribute("aria-selected", "true");
  await expect(dir).toHaveValue("/root");
  await docs.dblclick();
  await expect(dir).toHaveValue("/root/docs");
  await expect(files.getByRole("option")).toHaveCount(2);
  // Old dates are absolute. Recent ones are relative, with the full time available.
  const old = files.getByRole("option", { name: "old.txt" });
  await expect(old.locator("time")).toHaveText(/2001/);
  await expect(old.locator("time")).toHaveAttribute("datetime", /^2001-02-0[23]T/);
  await expect(old).toHaveAccessibleDescription(/modified .*2001/);
  const recent = files.getByRole("option", { name: /a%/ }).locator("time");
  await expect(recent).toHaveAttribute("title", /\d{4}/);
  const stamp = await recent.evaluate((time) => ({
    text: time.textContent,
    age: Math.abs(Date.now() - Date.parse(time.dateTime)),
  }));
  // Only compare wording when the guest and browser clocks agree.
  if (stamp.age < 30 * 60_000) expect(stamp.text).not.toMatch(/\d{4}/);
  await choose_command(desk, "Show hidden files");
  await expect(files.getByRole("option")).toHaveCount(3);
  await files.getByRole("button", { name: "Preview pane" }).click();
  await files.getByRole("option", { name: /a%/ }).click();
  const preview = nested(files, "- a% #.md");
  await expect(
    preview.frameLocator("iframe").getByRole("heading", { name: "Sample" }),
  ).toBeVisible();
  await expect(desk.locator("article")).toHaveCount(2);
  await button(files, "Edit").click();
  const editor = desk.locator("article").last().frameLocator("iframe");
  const field = editor.locator(".cm-content");
  await expect(field).toHaveText("# Sample");
  await field.focus();
  await page.keyboard.press("Control+Home");
  await page.keyboard.insertText("new ");
  await button(editor, "Save").click();
  await expect(editor.locator("output")).toHaveText("Saved");
  await button(desk.locator("article").last(), "Close pane").click();
  await expect(desk.locator("article")).toHaveCount(2);
  await expect(files.locator("iframe")).toHaveCount(0);
  await expect(files.getByRole("listbox")).toBeFocused();
  await expect(files.getByRole("option", { selected: true })).toContainText("13 B");
  await page.keyboard.press("ArrowRight");
  await expect(preview.frameLocator("iframe").locator("body")).toContainText("new # Sample");
  await button(files, "Back to files").click();
  await button(files, "Parent directory").click();
  await expect(dir).toHaveValue("/root");
  await expect(files.getByRole("option", { selected: true })).toHaveAccessibleName("docs");
  await files.getByRole("listbox").press("Enter");
  await expect(dir).toHaveValue("/root/docs");
  await button(desk.locator("article").last(), "Close pane").click();
  await expect(term.locator(".xterm-rows")).toContainText("result-new # Sample");
});

test("Edit says why it can't open a file that Files offers", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  await shell_command(page, term, "printf 'a\\0b' > image.bin; files");
  const files = nested(desk, "Files");
  await files.getByRole("option", { name: "image.bin" }).click({ button: "right" });
  await files.getByRole("menuitem", { name: "Edit" }).click();
  await expect(nested(desk, "image.bin").locator("output")).toHaveText("File contains NUL bytes");
});

test("files starts a shell here and never interprets a name as a command", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  await shell_command(
    page,
    nested(desk, "Terminal"),
    "mkdir /tmp/sub; printf 'ok' > '/tmp/sub/$(touch ran)'; open /tmp/sub",
  );
  const files = nested(desk, "/tmp/sub");
  const list = files.getByRole("listbox");
  await expect(list.getByRole("option").first()).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(nested(files, "$(touch ran)").locator("pre")).toHaveText("ok");
  await button(files, "Back to files").click();
  await button(files, "Shell here").click();
  const term = desk.locator("article").last().frameLocator("iframe");
  await expect(term.locator(".xterm-rows")).toContainText("/tmp/sub");
  await shell_command(page, term, "test ! -e ran && echo ok-$((20+3))");
  await expect(term.locator(".xterm-rows")).toContainText("ok-23");
});

test("files follows selection without stealing focus or keeping an obsolete preview", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1500, height: 720 });
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  await shell_command(
    page,
    nested(desk, "Terminal"),
    "mkdir /tmp/test; cd /tmp/test; echo one >a; echo two >b; echo three >c; files",
  );
  const files = nested(desk, "/tmp/test");
  const list = files.getByRole("listbox");
  await expect(list.getByRole("option").first()).toBeVisible();
  await page.keyboard.press("Space");
  await expect(nested(files, "a").locator("pre")).toHaveText("one");
  await expect(list).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("End");
  await expect(nested(files, "c").locator("pre")).toHaveText("three");
  await expect(files.locator("iframe")).toHaveCount(1);
  await expect(list).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("q");
  await expect(list).toBeFocused();
  await expect(files.locator("iframe")).toHaveCount(0);
  const address = files.getByRole("textbox", { name: "Directory" });
  await address.fill("/not-a-directory");
  await address.press("Enter");
  await expect(files.locator("output")).toHaveClass(/error/);
  await address.press("Escape");
  await expect(address).toHaveValue("/tmp/test");
  await expect(list).toBeFocused();
});

test("a phone opens Files in a new workspace and returns from a full width preview", async ({
  browser,
}) => {
  const page = await browser.newPage({
    viewport: { width: 375, height: 740 },
    hasTouch: true,
    colorScheme: "dark",
  });
  try {
    await page.goto("/");
    const desk = app(page);
    await check_shell(page, desk);
    await shell_command(page, nested(desk, "Terminal"), "files");
    const files = nested(desk, "Files");
    await expect(desk.locator("nav section")).toHaveCount(2);
    // Touch has no double-click, so one tap opens a folder.
    await files.getByRole("option", { name: "guide" }).tap();
    await expect(files.getByRole("textbox", { name: "Directory" })).toHaveValue("/root/guide");
    await button(files, "Parent directory").tap();
    await files.getByRole("option", { name: /README/ }).tap();
    await expect(files.getByRole("listbox")).toBeHidden();
    await expect(
      nested(files, "README.md").frameLocator("iframe").getByRole("heading", { name: "Lowland" }),
    ).toBeVisible();
    await expect(files.locator("body")).toHaveJSProperty(
      "scrollWidth",
      await files.locator("body").evaluate((el) => el.clientWidth),
    );
    await button(files, "Back to files").tap();
    await expect(files.getByRole("listbox")).toBeVisible();
    await expect(files.locator("iframe")).toHaveCount(0);
  } finally {
    await page.close();
  }
});

test("pick and plot fit a narrow touch screen", async ({ browser, baseURL, browserName }) => {
  const page = await browser.newPage({
    baseURL,
    viewport: { width: 320, height: 620 },
    isMobile: browserName !== "firefox",
    hasTouch: true,
    deviceScaleFactor: 2,
  });
  try {
    await page.goto("/");
    const desk = app(page),
      term = nested(desk, "Terminal");
    await check_shell(page, desk);
    await shell_command(page, term, "seq 5000 | pick; echo picked-$?");
    const pick = nested(desk, "Pick"),
      input = pick.getByRole("combobox");
    await expect(pick.getByRole("option").first()).toHaveAttribute("aria-setsize", "5000");
    await input.fill("123");
    const option = pick.getByRole("option", { name: "1234", exact: true });
    await expect(option).toBeVisible();
    expect(await pick.locator("header").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await option.tap();
    await expect(term.locator(".xterm-rows")).toContainText("picked-0");
    await shell_command(page, term, "seq 150 | awk '{print $1,sin($1),cos($1)}' | plot");
    const plot = nested(desk, "Plot"),
      chart = plot.getByRole("slider");
    await expect(plot.locator("output")).toHaveText("150 samples");
    await chart.tap({ position: { x: 120, y: 120 } });
    await expect(chart).not.toHaveAttribute("aria-valuenow", "150");
    expect(await plot.locator("#readout").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
  } finally {
    await page.close();
  }
});
test("pick and plot keep their selection across a round trip through the pane title", async ({
  page,
}) => {
  await page.goto("/");
  const desk = app(page),
    term = nested(desk, "Terminal");
  await check_shell(page, desk);
  const caption = desk.locator("article").last().locator(".caption");
  await shell_command(page, term, "printf 'one\\ntwo' | pick | od -An -tx1");
  const pick = nested(desk, "Pick"),
    input = pick.getByRole("combobox");
  await expect(pick.getByRole("option")).toHaveCount(2);
  await input.press("ArrowDown");
  await input.press("Tab");
  await expect(button(pick, "Choose")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(caption).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(input).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(term.locator(".xterm-rows")).toContainText("74 77 6f 0a");
  await shell_command(page, term, "seq 5 | plot");
  const plot = nested(desk, "Plot"),
    chart = plot.getByRole("slider");
  await expect(plot.locator("output")).toHaveText("5 samples");
  await chart.press("Home");
  await chart.press("Tab");
  await expect(caption).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(chart).toBeFocused();
  await expect(chart).toHaveAttribute("aria-valuenow", "1");
});

test("Files shows symlink targets and disables broken links and pipes at any width", async ({
  page,
}) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  await shell_command(
    page,
    nested(desk, "Terminal"),
    "chmod 750 notes.txt; ln -s notes.txt alias; ln -s missing broken; mkfifo stream; files",
  );
  const files = nested(desk, "Files");
  const row = (name) => files.getByRole("option", { name, exact: true });
  await expect(row("notes.txt")).not.toContainText("rwx");
  await expect(row("alias").locator(".target")).toHaveText("→ notes.txt");
  await expect(row("broken")).toHaveAttribute("aria-disabled", "true");
  await expect(row("stream")).toHaveAttribute("aria-disabled", "true");
  await page.setViewportSize({ width: 375, height: 680 });
  await files.getByRole("listbox").press("n");
  await expect(row("notes.txt")).toHaveAttribute("aria-selected", "true");
  await expect(files.locator("footer")).not.toContainText("rwx");
  expect(await files.locator("#list").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
});

test("the session editor and pager work with SQLite against the guest filesystem", async ({
  page,
}) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  await shell_command(page, term, '"$EDITOR" guide/commands.sql');
  const editor = nested(desk, "commands.sql");
  await expect(
    editor.locator(".cm-content .tok-keyword").filter({ hasText: "SELECT" }).first(),
  ).toHaveText("SELECT");
  await button(desk.locator("article").last(), "Close pane").click();
  await expect(editor.locator(".cm-content")).toHaveCount(0);
  await shell_command(
    page,
    term,
    'sqlite3 -header -csv :memory: < guide/commands.sql | "$PAGER" -t csv',
  );
  const result = nested(desk, "Standard input");
  await expect(result.locator("thead")).toContainText("executable");
  const busybox = result.locator("tbody tr").filter({ hasText: "busybox" });
  await expect(busybox).toContainText("/usr/bin/");
  expect(Number(await busybox.locator("td").nth(1).innerText())).toBeGreaterThan(10);
});

test("Git opens Edit for the commit message and Preview for a diff", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  await shell_command(
    page,
    term,
    "cd guide && git init -q -b work && git add commands.sql && git -c user.name=Guest -c user.email=guest@example.org commit",
  );
  const editor = nested(desk, "COMMIT_EDITMSG").locator(".cm-content");
  await expect(editor).toContainText("commands.sql");
  await editor.focus();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("Add query");
  await page.keyboard.press("Control+Enter");
  await expect(term.locator(".xterm-rows")).toContainText("1 file changed");
  await shell_command(page, term, "echo '-- note' >> commands.sql; git diff");
  const diff = nested(desk, "Standard input");
  await expect(diff.locator(".tok-inserted").last()).toHaveText("+-- note");
  await expect(diff.locator(".cm-content")).not.toContainText("\x1b");
  await page.keyboard.press("q");
  await expect(diff.locator(".cm-content")).toHaveCount(0);
});
