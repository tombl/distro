// SPDX-License-Identifier: MIT
// Drive the native apps through scripts/native.ts in a headless Chromium.
// Build them first. CHROMIUM names a browser other than Playwright's own.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createRequire } from "node:module";
import { createServer, type Socket } from "node:net";
import { after, before, test, type TestContext } from "node:test";
import type { Browser, FrameLocator, Page } from "@playwright/test";
import { prefix } from "./native-build.ts";

// Share the bridge suite's Playwright dependency.
const bridge = createRequire(new URL("../../bridge-site/package.json", import.meta.url));
const { chromium, expect } = bridge("@playwright/test") as typeof import("@playwright/test");

let browser: Browser;
before(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
});
after(() => browser.close());

async function launch(t: TestContext, ...command: string[]) {
  const helper = spawn(
    process.execPath,
    [import.meta.dirname + "/native.ts", "--no-open", ...command],
    { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, HOME: "/tmp" } },
  );
  t.after(() => helper.kill());
  let output = "";
  helper.stdout.setEncoding("utf8").on("data", (text) => (output += text));
  const exited = once(helper, "close");
  const [line] = await once(helper.stderr.setEncoding("utf8"), "data");
  helper.stderr.pipe(process.stderr);
  const url = String(line).trim();
  const page = await browser.newPage({ viewport: { width: 1400, height: 800 } });
  page.setDefaultTimeout(8_000);
  t.after(() => page.close());
  await page.goto(url);
  return { page, url, exited, output: () => output };
}

const window = (page: Page, title: string) =>
  page.locator("section", { has: page.locator("header", { hasText: title }) });
const app = (page: Page, title: string) =>
  window(page, title).locator("lowland-view > iframe").contentFrame();
const terminal = (frame: FrameLocator) => frame.locator(".xterm-helper-textarea");

function folder(t: TestContext) {
  const path = mkdtempSync("/tmp/lowland-test-");
  t.after(() => rmSync(path, { recursive: true }));
  return path;
}

test("Files previews a file, opens a terminal, and exits with its window", async (t) => {
  const directory = folder(t);
  writeFileSync(directory + "/hello.txt", "Hello from Linux\n");
  const { page, exited } = await launch(t, "files", directory);
  const files = app(page, directory.split("/").pop()!);
  const row = files.getByRole("option", { name: /hello\.txt/ });
  await row.click();
  if (!(await files.locator("aside").isVisible())) await page.keyboard.press("Space");
  const preview = files.locator("aside iframe").contentFrame();
  await expect(preview.locator("body")).toContainText("Hello from Linux");

  // Open uses the guest's dispatcher, not the desktop's own.
  await row.dblclick();
  const opened = window(page, "hello.txt");
  await expect(app(page, "hello.txt").locator("body")).toContainText("Hello from Linux");
  await opened.getByRole("button", { name: "Close" }).click();
  await expect(opened).toHaveCount(0);

  await files
    .getByRole("button", { name: /terminal|shell/i })
    .first()
    .click();
  const frame = page.locator("section").nth(1).locator("lowland-view > iframe").contentFrame();
  await terminal(frame).waitFor({ state: "attached" });
  await terminal(frame).focus();
  await page.keyboard.type("pwd > where; echo $LOWLAND_DISPLAY > display\n");
  await expect.poll(() => existsSync(directory + "/display")).toBe(true);
  await expect
    .poll(() => readFileSync(directory + "/display", "utf8"))
    .toMatch(/^unix:\/tmp\/lowland-\w+\/display-\d+\n$/);
  assert.equal(readFileSync(directory + "/where", "utf8"), directory + "\n");

  await page.locator("section").first().getByRole("button", { name: "Close" }).click();
  assert.deepEqual(await exited, [0, null]);
  await expect(page.getByRole("status")).toHaveText("The program has exited.");
});

test("Terminal nests a program and reports its command's status", async (t) => {
  const directory = folder(t);
  writeFileSync(directory + "/note.txt", "nested\n");
  const command = `preview ${directory}/note.txt; echo "closed $?" > ${directory}/closed; read -r code; exit $code`;
  const { page, exited } = await launch(t, "terminal", "sh", "-c", command);
  const frame = page.locator("lowland-view > iframe").contentFrame();
  const nested = frame.locator(".shell-view iframe").contentFrame();
  await expect(nested.locator("body")).toContainText("nested");
  assert.equal(existsSync(directory + "/closed"), false);
  await frame.getByRole("button", { name: "Return to shell" }).click();
  await expect.poll(() => existsSync(directory + "/closed")).toBe(true);
  await terminal(frame).focus();
  await page.keyboard.type("7\n");
  assert.deepEqual(await exited, [7, null]);
});

test("leaving the page ends the program", async (t) => {
  const { page, exited } = await launch(t, "processes");
  await expect(app(page, "Processes").locator("tbody")).toContainText("processes");
  await page.close();
  assert.deepEqual(await exited, [0, null]);
});

test("the program keeps its standard output", async (t) => {
  const { page, exited, output } = await launch(t, "sh", "-c", "printf 'one\\ntwo\\n' | pick");
  const picker = page.locator("lowland-view > iframe").contentFrame();
  await picker.getByRole("option", { name: "two" }).click();
  assert.deepEqual(await exited, [0, null]);
  assert.equal(output(), "two\n");
});

// The page names the display for a terminal's commands in its first message.
test("Terminal passes on a valid address of either kind and no other", async (t) => {
  const path = folder(t) + "/display-1";
  const server = createServer().listen(path);
  await once(server, "listening");
  t.after(() => server.close());
  async function open(...messages: string[]) {
    const connection = once(server, "connection") as Promise<[Socket]>;
    const child = spawn(
      prefix + "/bin/terminal",
      ["sh", "-c", "echo $LOWLAND_DISPLAY; read -r x"],
      {
        env: { ...process.env, LOWLAND_DISPLAY: "unix:" + path },
      },
    );
    const exited = once(child, "exit");
    const [socket] = await connection;
    const url = new URL(String((await once(socket, "data"))[0]).trim());
    const options = { headers: { Origin: url.origin } } as unknown as string[];
    const pty = new WebSocket(`ws://${url.host}/pty`, options);
    pty.binaryType = "arraybuffer";
    let output = "";
    const result = new Promise<string | number>((resolve) => {
      pty.onclose = ({ code }) => resolve(code);
      pty.onmessage = ({ data }) => {
        output += Buffer.from(data);
        if (output.includes("\n")) resolve(output.trim());
      };
    });
    pty.onopen = () => {
      for (const message of messages) pty.send(message);
    };
    const value = await result;
    socket.destroy();
    await exited;
    return value;
  }
  const longest = "unix:/" + "x".repeat(96) + "/display-1";
  for (const address of ["vsock:2:7000", "unix:/tmp/lowland-x/display-7001", longest])
    assert.equal(await open("size 24 80 " + address), address);
  for (const address of [
    "",
    "vsock:2:7000 x",
    "vsock:3:7000",
    "unix:/run/user/1000/bus",
    "unix:/tmp/../display-1",
    "unix:/x" + longest.slice("unix:/".length),
    "unix:/tmp/display-1\nx",
    "unix:/" + "x".repeat(300) + "/display-1",
  ])
    assert.equal(await open("size 24 80 " + address), 1002, address);
});

function status(url: string, method: string, headers: Record<string, string>) {
  return new Promise<number>((resolve, reject) => {
    request(url, { method, headers }, (response) => {
      response.resume();
      resolve(response.statusCode!);
    })
      .on("error", reject)
      .end();
  });
}

test("other sites reach neither the helper nor an app", async (t) => {
  const { page, url } = await launch(t, "files", folder(t));
  const origin = new URL(url).origin;
  assert.equal(await status(url, "GET", { Host: "evil.example" }), 403);
  assert.equal(await status(url + "listen/x", "POST", {}), 403);
  assert.equal(await status(url + "listen/x", "POST", { Origin: "https://evil.example" }), 403);
  assert.equal(await status(url + "events", "POST", { Origin: origin }), 409);

  const src = await page.locator("lowland-view > iframe").getAttribute("src");
  assert.equal(await status(src!, "GET", {}), 200);
  assert.equal(await status(src!, "GET", { Host: "evil.example" }), 400);
  assert.equal(await status(src + "list", "GET", { "Sec-Fetch-Site": "same-origin" }), 200);
  assert.equal(await status(src + "list", "GET", { "Sec-Fetch-Site": "cross-site" }), 400);

  // The page chooses addresses for Files. It must not name other sockets.
  const post = (body: string) =>
    fetch(src + "shell", { method: "POST", body }).then((response) => response.status);
  assert.equal(await post("unix:/run/user/1000/bus\n"), 400);
  assert.equal(await post("unix:/tmp/../tmp/display-1\n"), 400);
});
