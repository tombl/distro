import { expect, test, type Page } from "@playwright/test";

function trace(page: Page) {
  page.on("console", (message) => console.log(`[browser] ${message.text()}`));
  page.on("pageerror", (error) => console.error(`[browser] ${error.stack ?? error}`));
}

test("serves a page from busybox httpd inside a real guest", async ({ context, page }) => {
  test.setTimeout(180_000);
  trace(page);
  // The VM page boots the guest and binds each port on first demand.
  await page.goto("/vm.html");
  const guestOrigin = await page.evaluate(() => {
    const url = new URL(window.bridgeOrigin);
    url.hostname = "8080.bridge.localhost";
    return url.origin;
  });

  const guest = await context.newPage();
  trace(guest);
  // The cold navigation installs the worker and asks the VM page to serve this port.
  // The page self-reloads once bound, so poll on the served content.
  await guest.goto(`${guestOrigin}/`);
  await expect
    .poll(
      () =>
        guest
          .locator("body")
          .innerText()
          .catch(() => ""),
      { timeout: 120_000 },
    )
    .toContain("hello from the guest");
  await expect(page.locator("#status")).toContainText("serving");
  await expect(guest.locator("h1")).toHaveText("hello from the guest");

  for (const body of ["a=🌱&b=你好", ""]) {
    const echoed = await guest.evaluate(async (body) => {
      const response = await fetch("/cgi-bin/echo", { method: "POST", body });
      return response.text();
    }, body);
    expect(echoed).toBe(`${new TextEncoder().encode(body).length}:${body}`);
  }

  const missing = await guest.evaluate(async () => (await fetch("/missing")).status);
  expect(missing).toBe(404);
});

test("a standalone guest document upgrades its own port over the bridge", async ({
  context,
  page,
}) => {
  test.setTimeout(180_000);
  trace(page);
  await page.goto("/vm.html");
  const url = await page.evaluate(() => window.bridgeOrigin.replace("hub.", "8081."));
  const guest = await context.newPage();
  trace(guest);
  await guest.goto(url);
  await expect(guest.locator("h1")).toHaveText("Ready", { timeout: 120_000 });
  const result = await guest.evaluate(async () => {
    const First = (window as Window & typeof globalThis & { firstSocket: typeof WebSocket })
      .firstSocket;
    const socket = new First("/echo?test=1", ["echo"]);
    socket.binaryType = "arraybuffer";
    const messages: (number[] | string)[] = [];
    socket.onopen = () => {
      const bytes = new Uint8Array([42, 0, 1, 128, 255, 42]);
      socket.send(bytes.subarray(1, 5));
      bytes.fill(0);
      socket.send(new Blob(["blob"]));
      socket.send("🌱");
    };
    socket.onmessage = ({ data }) =>
      messages.push(typeof data === "string" ? data : [...new Uint8Array(data)]);
    const close = await new Promise<CloseEvent>((resolve) => (socket.onclose = resolve));
    return [
      document.compatMode,
      socket instanceof WebSocket,
      socket.protocol,
      messages,
      socket.bufferedAmount,
      close.code,
      close.reason,
      close.wasClean,
      socket.readyState,
    ];
  });
  expect(result).toEqual([
    "CSS1Compat",
    true,
    "echo",
    [[0, 1, 128, 255], [98, 108, 111, 98], "🌱"],
    0,
    1000,
    "bye",
    true,
    3,
  ]);
  const failure = await guest.evaluate(async () => {
    const events: string[] = [];
    const socket = new WebSocket("/no-upgrade");
    socket.addEventListener("error", () => events.push("error"));
    const close = await new Promise<CloseEvent>((resolve) =>
      socket.addEventListener("close", resolve),
    );
    return [events, close.code, close.wasClean];
  });
  expect(failure).toEqual([["error"], 1006, false]);
});
