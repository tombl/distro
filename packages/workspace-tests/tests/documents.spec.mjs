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

test("a Linux pipe is a plain text document", async ({ page }) => {
  await page.goto("/");
  const strip = app(page);
  const term = nested(strip, "Terminal");
  await expect(term.locator(".xterm-rows")).toContainText("#", { timeout: 45_000 });
  await term.locator(".xterm-helper-textarea").focus();
  await page.keyboard.type("printf '<b>text</b>' | open");
  await page.keyboard.press("Enter");
  const stream = nested(strip, "Standard input");
  await expect(stream.locator("pre")).toHaveText("<b>text</b>");
  await expect(stream.locator("b")).toHaveCount(0);
});

test("preview reads files, treats markup as text and returns to the shell", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  await shell_command(
    page,
    term,
    "printf '<b>one</b>\\ntwo' > 'a #1'; preview 'a #1'; echo closed-$?",
  );
  const pane = nested(desk, "a #1");
  await expect(pane.locator("pre")).toHaveText("<b>one</b>\ntwo");
  await expect(pane.locator("footer")).toContainText("2 lines");
  await choose_command(desk, "Disable line wrapping");
  await expect(pane.locator("pre")).toHaveCSS("white-space", "pre");
  await page.keyboard.press("q");
  await expect(term.locator(".xterm-rows")).toContainText("closed-0");
  await shell_command(page, term, "printf '\\000abc' | preview");
  const stdin = nested(desk, "Standard input");
  await expect(stdin.locator("pre")).toContainText("00 61 62 63");
  await stdin.locator("main").press("q");
  await expect(desk.locator("article")).toHaveCount(1);
  await shell_command(
    page,
    term,
    "echo R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw== | base64 -d | preview",
  );
  await expect(stdin.locator("footer")).toContainText("1 × 1");
  await expect(stdin.locator("img")).toBeVisible();
});

test("preview shows a pipeline before EOF and can dismiss an idle reader", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  await shell_command(
    page,
    term,
    "mkfifo feed; (echo first; exec sleep 60) >feed & pid=$!; preview <feed; echo done-$?; kill $pid",
  );
  const pane = nested(desk, "Standard input");
  await expect(pane.locator("pre")).toHaveText("first");
  await expect(pane.locator("footer")).toContainText("Reading");
  await pane.locator("main").press("q");
  await expect(desk.locator("article")).toHaveCount(1);
  await expect(term.locator(".xterm-rows")).toContainText("done-0");
});

test("preview bounds a large binary and closes cleanly", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  await shell_command(page, term, "preview /bin/busybox; echo back-$?");
  const pane = nested(desk, "busybox");
  await expect(pane.locator("footer")).toContainText("Truncated");
  await expect(pane.locator("pre")).toContainText("00 61 73 6d");
  await page.keyboard.press("q");
  await expect(term.locator(".xterm-rows")).toContainText("back-0");
});

test("preview highlights piped code read-only and keeps pager shortcuts", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  await shell_command(page, term, "echo 'const x = 42' | preview -t js");
  const pane = nested(desk, "Standard input");
  const field = pane.locator(".cm-content");
  await expect(field.locator(".tok-keyword")).toHaveText("const");
  await expect(field).toHaveAttribute("contenteditable", "false");
  await expect(field).toHaveClass(/cm-lineWrapping/);
  await field.press("x");
  await expect(field).toHaveText("const x = 42");
  await field.press("Control+f");
  const search = pane.locator(".cm-search input[name=search]");
  const find = button(pane, "Find");
  await expect(find).toHaveAttribute("aria-pressed", "true");
  await expect(button(pane, "Next")).toHaveAttribute("title", "Next");
  await expect(button(pane, "Previous")).toHaveAttribute("title", "Previous");
  await search.fill("q");
  await search.press("Escape");
  await expect(find).toHaveAttribute("aria-pressed", "false");
  await find.click();
  await expect(search).toBeVisible();
  await find.click();
  await expect(search).toHaveCount(0);
  await choose_command(desk, "Disable line wrapping");
  await expect(field).not.toHaveClass(/cm-lineWrapping/);
  await field.press("q");
  await expect(desk.locator("article")).toHaveCount(1);
});

test("preview renders Markdown pipes and keeps the original source", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  await shell_command(
    page,
    term,
    "printf '# Hello\\n\\n[Next](#end) · [Web](https://example.org) · [Local](./other.md)\\n\\n## End' | preview -t md",
  );
  const pane = nested(desk, "Standard input");
  const doc = nested(pane, "Markdown");
  await expect(doc.locator("h1")).toHaveText("Hello");
  await expect(doc.getByText("Web")).toHaveAttribute("target", "_blank");
  await expect(doc.getByText("Local")).toHaveAttribute("href", "./other.md");
  await expect(doc.locator("h2")).toHaveAttribute("id", "end");
  await page
    .context()
    .route("https://example.org/**", (route) => route.fulfill({ body: "Outside" }));
  const opened = page.context().waitForEvent("page");
  await doc.getByText("Web").click();
  const external = await opened;
  await expect(external.locator("body")).toHaveText("Outside");
  await external.close();
  await doc.getByText("Next").click();
  await expect
    .poll(() => doc.locator("body").evaluate((el) => el.ownerDocument.URL))
    .toBe("about:srcdoc#end");
  const bar = pane.locator("footer");
  const height = await bar.evaluate((el) => el.offsetHeight);
  // A switch must not expose the unstyled stream before the gutter is ready.
  await bar.evaluate((el) => {
    const page = el.ownerDocument;
    function sample() {
      const pre = page.querySelector("pre");
      if (!pre) return;
      if (pre.offsetHeight && getComputedStyle(pre).visibility === "visible")
        el.dataset.flashed = "yes";
      requestAnimationFrame(sample);
    }
    sample();
  });
  await button(pane, "Source").click();
  await expect(pane.locator(".cm-content")).toBeVisible();
  await expect(pane.locator(".cm-content")).toContainText("[Next](#end)");
  await expect(bar).not.toHaveAttribute("data-flashed", "yes");
  expect(await bar.evaluate((el) => el.offsetHeight)).toBe(height);
  await button(pane, "Page").click();
  await expect(doc.locator("h2")).toBeVisible();
  await doc.locator("body").press("q");
  await expect(desk.locator("article")).toHaveCount(1);
});

test("Markdown links follow their file and Back restores piped input", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  await shell_command(
    page,
    term,
    "mkdir parts; echo '# Second' > 'parts/a b.md'; echo '[Up](../notes.txt)' >> 'parts/a b.md'; echo hello > notes.txt; echo '[Open](parts/a%20b.md) [Missing](absent.md)' | preview -t md",
  );
  const pane = nested(desk, "Standard input");
  const doc = nested(pane, "Markdown");
  await doc.getByText("Missing").click();
  await expect(pane.locator("footer")).toContainText("absent.md");
  await doc.getByText("Open").click();
  await expect(doc.getByRole("heading")).toHaveText("Second");
  await expect(desk.locator(".caption").last()).toContainText("a b.md");
  await doc.getByText("Up").click();
  await expect(pane.locator("pre")).toHaveText("hello");
  await button(pane, "Back").click();
  await expect(doc.getByRole("heading")).toHaveText("Second");
  await doc.locator("body").press("Alt+ArrowLeft");
  await expect(doc.getByText("Open")).toBeVisible();
  await expect(button(pane, "Back")).toBeHidden();
  await expect(desk.locator("article")).toHaveCount(2);
  await button(pane, "Source").click();
  await expect(pane.locator(".cm-content")).toContainText("parts/a%20b.md");
});

test("Markdown follows a heading relative to a named input and restores scroll", async ({
  page,
}) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  await shell_command(
    page,
    nested(desk, "Terminal"),
    "mkdir -p book/sub; seq 100 | sed 's/^/# /' > book/start.md; echo '[Read](sub/end.md#last-page)' >> book/start.md; seq 200 | sed 's/^/# /' > book/sub/end.md; echo '## Last page' >> book/sub/end.md; preview book/start.md",
  );
  const pane = nested(desk, "start.md");
  const doc = nested(pane, "Markdown");
  const read = doc.getByRole("link", { name: "Read" });
  await read.scrollIntoViewIfNeeded();
  const offset = () =>
    doc.locator("body").evaluate((el) => el.ownerDocument.scrollingElement.scrollTop);
  const before = await offset();
  expect(before).toBeGreaterThan(0);
  await read.press("Enter");
  await expect(doc.getByRole("heading", { name: "Last page" })).toBeInViewport();
  await doc.locator("body").press("Alt+ArrowLeft");
  await expect(read).toBeInViewport();
  await expect.poll(offset).toBe(before);
});

test("Markdown fences use the source grammars without mounting editors", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  await shell_command(
    page,
    term,
    'printf \'```typescript\\nconst hello: string = "<hi>"\\n```\\n\\n```sh\\necho "hello"\\n```\\n\\n```mystery\\nno colours\\n```\' > test.md; preview test.md',
  );
  const pane = nested(desk, "test.md");
  const doc = nested(pane, "Markdown");
  const blocks = doc.locator("pre > code");
  await expect(blocks).toHaveCount(3);
  await expect(blocks.first().locator(".tok-keyword").first()).toHaveText("const");
  await expect(blocks.first()).toHaveText('const hello: string = "<hi>"');
  await expect(blocks.nth(1).locator(".tok-builtin")).toHaveText("echo");
  await expect(blocks.last()).toHaveText("no colours");
  await expect(blocks.last().locator("span")).toHaveCount(0);
  await expect(doc.locator(".cm-editor")).toHaveCount(0);
  const keyword = blocks.first().locator(".tok-keyword").first();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(keyword).toHaveCSS("color", "rgb(214, 163, 239)");
  await button(pane, "Source").click();
  await expect(pane.locator(".cm-content .tok-keyword").first()).toHaveText("const");
});

test("Markdown in Files keeps the selected path and editor in sync", async ({ page }) => {
  await page.setViewportSize({ width: 1540, height: 830 });
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  await shell_command(page, nested(desk, "Terminal"), "files");
  const files = nested(desk, "Files");
  await files.getByRole("button", { name: "Preview pane" }).click();
  await files.getByRole("option", { name: /README/ }).click();
  const inspector = files.frameLocator("aside iframe");
  const doc = nested(inspector, "Markdown");
  await doc.getByRole("link", { name: "Using pipes" }).click();
  await expect(doc.getByRole("heading", { name: "Pipes", exact: true })).toBeVisible();
  const directory = files.getByRole("textbox", { name: "Directory" });
  const selected = files.getByRole("option", { selected: true });
  await expect(directory).toHaveValue("/root/guide");
  await expect(selected).toContainText("Pipes.md");
  await expect(doc.locator("pre .tok-builtin").first()).toHaveText("find");
  await doc.getByRole("link", { name: "Working with files" }).click();
  await expect(selected).toContainText("Files.md");
  await button(inspector, "Back").click();
  await expect(selected).toContainText("Pipes.md");
  await button(inspector, "Source").click();
  await button(inspector, "Find").click();
  await expect(inspector.locator(".cm-search")).toBeVisible();
  await button(inspector, "Find").click();
  await button(inspector, "Back").click();
  await expect(doc.getByRole("heading", { name: "Lowland", exact: true })).toBeVisible();
  await expect(directory).toHaveValue("/root");
  await expect(selected).toContainText("README.md");
  await doc.getByRole("link", { name: "Working with files" }).click();
  await expect(selected).toContainText("Files.md");
  await button(files, "Edit").click();
  await expect(nested(desk, "Files.md").locator(".cm-content")).toContainText("Working with files");
});

test("preview opens HTML inertly and honors an explicit text override", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  await shell_command(
    page,
    term,
    "echo '<h1>Read</h1><a href=\"next.md\">Local</a><script>document.body.remove()</script>' > test.html; preview test.html",
  );
  const pane = nested(desk, "test.html");
  const doc = nested(pane, "HTML");
  await expect(doc.locator("h1")).toHaveText("Read");
  await expect(doc.locator("script")).toHaveCount(0);
  await expect(doc.getByText("Local")).toHaveAttribute("aria-disabled", "true");
  await expect(pane.locator(".cm-editor")).toHaveCount(0);
  await button(pane, "Source").click();
  await expect(pane.locator(".cm-content")).toContainText("<h1>Read</h1>");
  await pane.locator(".cm-content").press("q");
  await expect(desk.locator("article")).toHaveCount(1);
  await shell_command(page, term, "preview -t txt test.html");
  await expect(pane.locator("pre")).toContainText("<h1>Read</h1>");
  await expect(pane.locator("iframe")).toHaveCount(0);
});

test("preview opens directly on the CSV and keeps the sorted selection through source view", async ({
  page,
}) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  await shell_command(page, term, 'printf \'Name,N\\n"a,b",10\\n"two\\nlines",2\\n\' | preview');
  const pane = nested(desk, "Standard input");
  const rows = pane.locator("tbody tr");
  await expect(rows).toHaveCount(2);
  await expect(rows.first().locator("td").first()).toHaveText("a,b");
  await button(pane, "N").click();
  await expect(rows.first().locator("td").first()).toHaveText("two\nlines");
  await rows.first().locator("td").first().click();
  await expect(pane.locator("footer")).toContainText("Lines 3–4");
  await expect(pane.getByRole("searchbox")).toHaveCount(0);
  await button(pane, "Source").click();
  await expect(pane.locator(".cm-content")).toContainText('"a,b",10');
  await expect(pane.locator(".cm-gutterElement.record")).toHaveText(["3", "4"]);
  await expect(pane.locator(".cm-line.record")).toHaveText(['"two', 'lines",2']);
  await button(pane, "Table").click();
  await expect(rows).toHaveCount(2);
  await expect(rows.first().locator("button")).toHaveAttribute("aria-pressed", "true");
  await rows.first().locator("button").press("ArrowDown");
  await expect(pane.locator("footer")).toContainText("Line 2");
});

test("edit creates a file in the caller's directory and saves through Linux", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  await shell_command(
    page,
    term,
    "cd /tmp; edit 'a #1.md'; echo returned-$?; cat 'a #1.md'; echo; echo size-$(wc -c < 'a #1.md')",
  );
  const editor = nested(desk, "a #1.md");
  const field = editor.locator(".cm-content");
  await expect(editor.locator("output")).toHaveText("New file");
  const find = button(editor, "Find");
  await find.click();
  await expect(find).toHaveAttribute("aria-pressed", "true");
  await find.click();
  await expect(find).toHaveAttribute("aria-pressed", "false");
  await expect(editor.locator(".cm-search")).toHaveCount(0);
  await field.focus();
  await page.keyboard.insertText("# Héllo 你好");
  await expect(editor.locator("output")).toHaveText("Unsaved");
  await page.keyboard.press("Control+s");
  await expect(editor.locator("output")).toHaveText("Saved");
  await page.keyboard.insertText("!");
  const close = button(desk.locator("article").last(), "Close pane");
  await close.click();
  await button(editor, "Cancel").click();
  await expect(field).toContainText("你好!");
  await close.click();
  await button(editor.locator(".decision"), "Save").click();
  await expect(desk.locator("article")).toHaveCount(1);
  await expect(term.locator(".xterm-rows")).toContainText("returned-0");
  await expect(term.locator(".xterm-rows")).toContainText("Héllo 你好!");
  await expect(term.locator(".xterm-rows")).toContainText("size-16");
});

test("edit preserves CRLF and executable mode and refuses a stale write", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  await shell_command(page, term, "printf 'one\\r\\n' > a.sh; chmod +x a.sh; edit a.sh &");
  const editor = nested(desk, "a.sh");
  const field = editor.locator(".cm-content");
  await expect(field).toContainText("one");
  const jump = button(editor, "Go to line");
  await jump.click();
  const address = editor.locator('input[name="line"]');
  await expect(address).toBeFocused();
  await expect(jump).toHaveAttribute("aria-pressed", "true");
  await expect(editor.locator(".cm-dialog-close")).toBeHidden();
  await jump.click();
  await expect(address).toBeHidden();
  await expect(jump).toHaveAttribute("aria-pressed", "false");
  await expect(field).toBeFocused();
  await field.press("Control+Alt+g");
  await expect(jump).toHaveAttribute("aria-pressed", "true");
  await address.press("Escape");
  await expect(jump).toHaveAttribute("aria-pressed", "false");
  await jump.click();
  await address.fill("2");
  await address.press("Enter");
  await expect(jump).toHaveAttribute("aria-pressed", "false");
  await expect(jump).toContainText("Ln 2");
  await field.focus();
  await page.keyboard.press("Control+Home");
  await page.keyboard.insertText("new-");
  await button(editor, "Save").click();
  await expect(editor.locator("output")).toHaveText("Saved");
  await shell_command(
    page,
    term,
    "test -x a.sh && echo size-$(wc -c <a.sh); echo external >a.sh; echo ok-$((2+3))",
  );
  await expect(term.locator(".xterm-rows")).toContainText("ok-5");
  await expect(term.locator(".xterm-rows")).toContainText("size-9");
  await field.focus();
  await page.keyboard.insertText("draft-");
  await button(editor, "Save").click();
  await expect(editor.locator("output")).toHaveText("File changed on disk");
  await expect(field).toContainText("draft-");
  await button(desk.locator("article").last(), "Close pane").click();
  await button(editor, "Discard").click();
  await shell_command(page, term, "echo disk-$(cat a.sh)");
  await expect(term.locator(".xterm-rows")).toContainText("disk-external");
});

test("two editors of one file take turns to save it", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  await shell_command(page, term, "echo first >turns");
  const editors = desk.locator('article iframe[title^="turns"]');
  for (const [index, word] of ["one", "two"].entries()) {
    await shell_command(page, term, "edit turns &");
    await expect(editors).toHaveCount(index + 1);
    const field = editors.nth(index).contentFrame().locator(".cm-content");
    await field.click();
    await page.keyboard.type(word);
    await expect(field).toContainText(word);
  }
  // Hold the lock that a save takes, so that both are waiting for it.
  await shell_command(page, term, "flock . sh -c 'echo held-$((1+1)); read x'");
  await expect(term.locator(".xterm-rows")).toContainText("held-2");
  const status = (index) => editors.nth(index).contentFrame().locator("output");
  for (const index of [0, 1]) {
    await editors.nth(index).contentFrame().getByRole("button", { name: "Save" }).click();
    await expect(status(index)).toHaveText("Saving…");
  }
  await shell_command(page, term, "");
  await expect(status(0)).toHaveText(/^(Saved|File changed on disk)$/);
  await expect(status(1)).toHaveText(/^(Saved|File changed on disk)$/);
  const results = [await status(0).innerText(), await status(1).innerText()];
  expect(results.sort()).toEqual(["File changed on disk", "Saved"]);
});

test("edit tracks undo and saves an empty document on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 720 });
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  await shell_command(page, term, "echo hello >x; edit x; test ! -s x && echo empty-$((2+3))");
  const editor = nested(desk, "x");
  const field = editor.locator(".cm-content");
  await expect(field).toContainText("hello");
  await field.focus();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Backspace");
  await expect(editor.locator("output")).toHaveText("Unsaved");
  await page.keyboard.press("Control+z");
  await expect(editor.locator("output")).toHaveText("Saved");
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Control+Enter");
  await expect(term.locator(".xterm-rows")).toContainText("empty-5");
});
