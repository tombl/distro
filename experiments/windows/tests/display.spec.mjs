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

test("one guest program can be the whole session", async ({ page }) => {
  await page.goto("/?image=notes");
  await expect(page).toHaveTitle("Notes · Lowland");
  const log = page.locator("pre[role=log]");
  await expect(log).toContainText("Linux version");
  await expect(log).toContainText("Starting /etc/session");
  await expect(page.locator("time")).toHaveCount(0);
  await expect(log).toContainText("8080 · service worker connected");
  await expect(log).toContainText("8081 · service worker connected");
  await expect(log).toBeHidden();
  const notes = app(page);
  await expect_blank_note(note(notes));
  await expect(notes.locator("iframe")).toHaveCount(0);
  await expect(page.locator("iframe:visible")).toHaveCount(1);
  for (const text of ["Linux · 你好 🐧\n", ""]) {
    await note(notes).fill(text);
    await button(notes, "Save").click();
    await expect(notes.getByRole("status")).toHaveText("Saved in this session");
    const disk = await note(notes).evaluate(async () => (await fetch("/cgi-bin/note")).text());
    expect(disk).toBe(text);
  }
});

test("a nested manager uses the same file and the same window messages", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle("Workspaces · Lowland");
  const desk = app(page);
  await check_shell(page, desk);
  await page.keyboard.type("notes &");
  await page.keyboard.press("Enter");
  const notes = nested(desk, "Notes");
  await expect_blank_note(note(notes));
  const body = "A note saved by the first manager.";
  await note(notes).click();
  await note(notes).fill(body);
  await expect(desk.getByText("Notes •", { exact: true })).toBeVisible();
  await button(notes, "Save").click();
  await expect(notes.getByRole("status")).toHaveText("Saved in this session");
  await button(desk.locator("article").last(), "Close pane").click();
  await nested(desk, "Terminal").locator(".xterm-helper-textarea").focus();
  await page.keyboard.type("tiles");
  await page.keyboard.press("Enter");
  const tiles = nested(desk, "Tiles");
  await expect(note(nested(tiles, "Notes"))).toHaveValue(body);
  await button(tiles, "Close Notes").click();
  await button(nested(tiles, "System"), "Processes").click();
  await expect(nested(tiles, "Processes").locator("tbody")).toContainText("httpd");
  await button(tiles, "Notes").click();
  await expect(note(nested(tiles, "Notes"))).toHaveValue(body);
});

test("a different root manager boots without changing the host", async ({ page }) => {
  await page.goto("/?image=tiles");
  await expect(page).toHaveTitle("Tiles · Lowland");
  await expect_blank_note(note(nested(app(page), "Notes")));
  await expect(button(app(page), "Maximize")).toHaveCount(0);
  await button(app(page), "Close System").click();
  await expect(app(page).locator("iframe")).toHaveCount(1);
  await button(app(page), "System").click();
  await expect(nested(app(page), "System").locator("#kernel")).toHaveText(/^Linux .* wasm$/);
});

test("a missing relay reconnects without restarting Linux", async ({ page, baseURL }) => {
  const relay = new URL("/_bridge/bridge.html", baseURL);
  relay.port = String(Number(relay.port) + 2);
  let attempts = 0;
  await page.route(relay.href, route => ++attempts === 1 ? route.abort() : route.continue());
  await page.goto("/");
  const log = page.locator("pre[role=log]");
  await expect(page).toHaveTitle("Workspaces · Lowland", { timeout: 45_000 });
  expect(attempts).toBe(2);
  await expect(log).toContainText("8081 · service worker connected");
  expect((await log.textContent()).match(/Linux ready/g)).toHaveLength(1);
});

test("switching images in one tab binds the new VM before navigation", async ({ page }) => {
  await page.goto("/?image=notes");
  await expect_blank_note(note(app(page)));
  await page.goto("/?image=tiles");
  await expect(page).toHaveTitle("Tiles · Lowland", { timeout: 45_000 });
  await expect_blank_note(note(nested(app(page), "Notes")));
});

test("plain HTML written by the shell opens without a window client", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  const term = nested(desk, "Terminal");
  await expect(term.locator(".xterm-rows")).toContainText("#", { timeout: 45_000 });
  await term.locator(".xterm-helper-textarea").focus();
  await page.keyboard.type(
    "echo '<h1>From Linux</h1><input type=range>' > /www/hello.html && view http://localhost:8081/hello.html",
  );
  await page.keyboard.press("Enter");
  const frame = nested(desk, "http://localhost:8081/hello.html");
  await expect(frame.getByRole("heading")).toHaveText("From Linux");
  const slider = frame.getByRole("slider");
  await slider.press("ArrowRight");
  await expect(slider).toHaveValue("51");
  await slider.press("Tab");
  await expect(desk.locator("article").last().locator(".caption")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(slider).toBeFocused();
  await expect(slider).toHaveValue("51");
});

test("vsock views outlive the callback and close from either end", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  const screen = term.locator(".xterm-rows");
  const views = desk.locator("lowland-view");
  async function run(command) {
    await term.locator(".xterm-helper-textarea").focus();
    await page.keyboard.type(command);
    await page.keyboard.press("Enter");
  }
  await run("notes; echo returned-$((6*7))");
  await expect(desk.locator('iframe[title="Notes"]')).toBeVisible();
  await expect(screen).not.toContainText("returned-42");
  await desk.locator("article .caption span").last().click({ button: "middle" });
  await expect(screen).toContainText("returned-42");
  await expect(views).toHaveCount(1);

  await run(
    "echo '<b>plain HTML</b>' >/www/demo.html; view http://localhost:8081/demo.html & pid=$!",
  );
  const plain = nested(desk, "http://localhost:8081/demo.html");
  await expect(plain.locator("b")).toHaveText("plain HTML");
  await run("kill $pid");
  await expect(views).toHaveCount(1);
  await run("exec notes");
  await expect(desk.locator('iframe[title="Notes"]')).toBeVisible();
  await desk.locator("article .caption span").last().click({ button: "middle" });
  await expect(views).toHaveCount(0);
});

test("dynamic ports serve independent guest sites and ordinary form posts", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  async function run(command) {
    await term.locator(".xterm-helper-textarea").focus();
    await page.keyboard.type(command);
    await page.keyboard.press("Enter");
  }
  const first = "http://localhost:39104/";
  const second = "http://127.0.0.1:42813/";
  await run(
    "mkdir -p /tmp/a/cgi-bin /tmp/b; echo '<form method=post action=/cgi-bin/echo><input name=text value=hello><button>Send</button></form>' >/tmp/a/index.html",
  );
  await run(
    "printf '#!/bin/sh\\necho Content-Type: text/plain\\necho\\nhead -c $CONTENT_LENGTH\\n' >/tmp/a/cgi-bin/echo; chmod +x /tmp/a/cgi-bin/echo; echo '<h1>Second</h1>' >/tmp/b/index.html",
  );
  await run("httpd -p 39104 -h /tmp/a && httpd -p 42813 -h /tmp/b && echo ready-$((70+3))");
  await expect(term.locator(".xterm-rows")).toContainText("ready-73");
  await run("view " + first + " &");
  const a = nested(desk, first);
  await expect(desk.locator("iframe").last()).toHaveAttribute("title", first);
  await expect(a.locator("body")).toContainText("Send");
  await expect(button(a, "Send")).toBeVisible();
  await button(a, "Send").click();
  await expect(a.locator("body")).toContainText("text=hello");
  await run("view " + second + " &");
  const b = nested(desk, second);
  await expect(b.getByRole("heading")).toHaveText("Second");
  expect(await a.locator("body").evaluate(() => location.origin)).not.toBe(
    await b.locator("body").evaluate(() => location.origin),
  );
  await button(desk, "Close pane").last().click();
  await expect(a.locator("body")).toContainText("text=hello");
});

test("form notes saves to Linux without replacing the editor or running scripts", async ({
  page,
}) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  await page.keyboard.type("notes --form");
  await page.keyboard.press("Enter");
  const editor = nested(desk, "http://localhost:8081/cgi-bin/notes");
  const field = note(editor);
  const receipt = nested(editor, "Last save");
  await expect_blank_note(field);
  await expect(editor.locator('script:not([src^="/_bridge/"])')).toHaveCount(0);

  const value = "\n<tag> & + = 你好 🪴\n</textarea><script>throw 1</script>\n\n";
  for (const text of [value, "No trailing newline", ""]) {
    const original = await field.elementHandle();
    await field.fill(text);
    await button(editor, "Save").click();
    await expect(receipt.locator("body")).toContainText(
      "Saved " + Buffer.byteLength(text) + " bytes",
    );
    expect(await original.evaluate((el) => el.isConnected)).toBe(true);
    expect(await field.evaluate(async () => (await fetch("/cgi-bin/note")).text())).toBe(text);
    const frame = await original.ownerFrame();
    await frame.goto(frame.url());
    await expect(field).toHaveValue(text);
    await expect(editor.locator('script:not([src^="/_bridge/"])')).toHaveCount(0);
  }
});

test("nested displays route children locally and unwind to the original shell", async ({
  page,
}) => {
  await page.goto("/?image=term");
  const outer = app(page);
  await expect(outer.locator(".xterm-rows")).toContainText("#");
  await shell_command(page, outer, "workspace; echo outer-$((3+4))");
  const inner = outer.frameLocator('iframe[title^="http://localhost:8080/workspace/"]');
  await check_shell(page, inner);
  const middle = nested(inner, "Terminal");
  await shell_command(page, middle, "workspace; echo inner-$((5+4))");
  const last = nested(inner, "Workspaces");
  await check_shell(page, last);
  await shell_command(page, nested(last, "Terminal"), "notes");
  await expect_blank_note(note(nested(last, "Notes")));
  await expect(last.locator("article")).toHaveCount(2);
  await expect(inner.locator("article")).toHaveCount(2);
  await button(last, "Close pane").last().click();
  await shell_command(page, nested(last, "Terminal"), "exit");
  await expect(middle.locator(".xterm-rows")).toContainText("inner-9");
  await shell_command(page, middle, "exit");
  await expect(outer.locator(".xterm-rows")).toContainText("outer-7");
  await expect(outer.locator(".shell-view")).toHaveCount(0);
});

test("a bare browser host can present guest HTTP without a guest manager", async ({ page }) => {
  // Use a real loopback response so browser network policy also applies
  // to the child origins exactly as it does in the preview.
  await page.goto("/blank.html");
  await page.evaluate(async () => {
    const { boot } = await import("/boot.js");
    const { serve } = await import("/display/display.js");
    const { displayHost } = await import("/display-host.js");
    const { guestOrigins } = await import("/http.js");
    const image = new Uint8Array(await (await fetch("/images/bare.erofs")).arrayBuffer());
    const { machine, guest, vsock, handler } = await boot(image);
    const { dynamic } = await (await fetch("/origins.json")).json();
    const relay = guestOrigins(handler, { origins: {}, dynamic });
    await guest.fs.mkdir("/www");
    await guest.fs.writeTextFile("/www/direct.html", "<h1>Hello from the guest</h1>");
    const host = displayHost(vsock, relay);
    const display = await serve(host, (view) => document.body.append(view));
    const url = "http://localhost:8081/direct.html?demo=1#title";
    await guest.spawn(["/bin/busybox", "httpd", "-f", "-p", "8081", "-h", "/www"]);
    // Keep readiness in this fixture, outside the display protocol.
    const get = handler(8081);
    const deadline = performance.now() + 15_000;
    for (;;) {
      try {
        const response = await get(new Request(url));
        if ((await response.text()).includes("Hello from the guest")) break;
        throw new Error("Expected the guest test document");
      } catch (error) {
        if (performance.now() > deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, 80));
      }
    }
    const child = await guest.spawn(["/usr/bin/view", url], {
      env: { LOWLAND_DISPLAY: display.address },
    });
    window.finish = async () => {
      try {
        const view = document.querySelector("lowland-view");
        const info = { url: view.url, src: view.frame.src, connected: view.isConnected };
        view.close();
        await view.closed;
        return { ...info, code: (await child.status).code, removed: !view.isConnected };
      } finally {
        relay.close();
        await machine[Symbol.asyncDispose]();
      }
    };
    window.stopListening = display.close;
  });
  await expect(page.locator("lowland-view")).toHaveCount(1);
  await page.evaluate(() => window.stopListening());
  await expect(page.frameLocator("lowland-view iframe").getByRole("heading")).toHaveText(
    "Hello from the guest",
  );
  const result = await page.evaluate(() => window.finish());
  expect(result.url).toBe("http://localhost:8081/direct.html?demo=1#title");
  expect(result.src).toMatch(/\/direct\.html\?demo=1#title$/);
  expect(result).toMatchObject({ connected: true, removed: true, code: 0 });
});

test("a new executable on PATH presents a page and returns its exit status", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  await check_shell(page, desk);
  const term = nested(desk, "Terminal");
  await shell_command(page, term, "echo '<h1>New app</h1>' >/www/sample.html");
  await shell_command(
    page,
    term,
    "printf '%s\\n' '#!/bin/sh' 'view http://localhost:8081/sample.html' 'exit 17' >/usr/bin/sample",
  );
  await shell_command(page, term, "chmod +x /usr/bin/sample; sample; echo status-$?");
  await expect(nested(desk, "http://localhost:8081/sample.html").getByRole("heading")).toHaveText(
    "New app",
  );
  const screen = term.locator(".xterm-rows");
  await expect(screen).not.toContainText("status-17");
  await button(desk.locator("article").last(), "Close pane").click();
  await expect(screen).toContainText("status-17");
  await shell_command(page, term, "open notes || echo rejected-$((2+3))");
  await expect(screen).toContainText("rejected-5");
  await expect(desk.locator("article")).toHaveCount(1);
});
