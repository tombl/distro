// SPDX-License-Identifier: MIT
import { test, expect, app, button, nested, note, expect_blank_note } from "./guest.mjs";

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

test("switching images in one tab binds the new VM before navigation", async ({ page }) => {
  await page.goto("/?image=notes");
  await expect_blank_note(note(app(page)));
  await page.goto("/?image=tiles");
  await expect(page).toHaveTitle("Tiles · Lowland", { timeout: 45_000 });
  await expect_blank_note(note(nested(app(page), "Notes")));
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
    await guest.exec(["/bin/busybox", "httpd", "-f", "-p", "8081", "-h", "/www"]);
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
    const child = await guest.exec(["/usr/bin/view", url], {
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
