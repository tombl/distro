import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { testAsset } from "../../../scripts/test-assets.ts";

// The deployed site, from the config's second web server.
test.use({ baseURL: process.env.SITE_BASE_URL });

// The whole terminal buffer, scrollback included, with rows that xterm wrapped
// joined back up, so output that later boot messages scroll out of view
// still counts.
function terminalText(page) {
  return page.evaluate(() => {
    const buffer = window.terminal.buffer.active;
    let text = "";
    for (let row = 0; row < buffer.length; row++) {
      const line = buffer.getLine(row);
      if (row > 0 && !line.isWrapped) text += "\n";
      text += line.translateToString(true);
    }
    return text;
  });
}

// Commands print their markers through printf, so a pattern anchored to a
// whole line matches the output and never the echoed command.
function expectOutput(page, pattern, options) {
  return expect.poll(() => terminalText(page), options).toMatch(pattern);
}

async function run(input, command) {
  await input.pressSequentially(command);
  await input.press("Enter");
}

// The motd banner can scroll away before anything looks for it, so readiness
// is a round trip through the shell: retype a marker command until its output
// comes back.
async function waitForShell(page) {
  await expect(page.locator("[data-terminal]")).toHaveAttribute("aria-busy", "false", {
    timeout: 30_000,
  });
  const input = page.locator(".xterm-helper-textarea");
  const id = Math.random().toString(36).slice(2, 10);
  await expect(async () => {
    await run(input, `printf 'ready-%s\\n' ${id}`);
    await expectOutput(page, new RegExp(`^ready-${id}$`, "m"), { timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
  return input;
}

async function waitForGuest(page) {
  const input = await waitForShell(page);
  await run(
    input,
    "until grep -q ' /boot virtiofs ' /proc/mounts; do sleep 1; done; printf 'boot-%s\\n' mounted",
  );
  await expectOutput(page, /^boot-mounted$/m, { timeout: 30_000 });
  return input;
}

test.beforeEach(async ({ page }) => {
  await page.route("https://assets.low.land/apk/**", async (route) => {
    const requested = new URL(route.request().url());
    const local = new URL(requested.pathname + requested.search, page.url());
    const response = await page.request.get(local.href);
    await route.fulfill({ response });
  });
});

// Supply the test trust root from the local fixture, independently of the
// package server. Only the live guest's temporary overlay changes.
async function trustCandidate(input) {
  const key = await readFile(await testAsset("site-test.rsa.pub"), "base64");
  await run(input, `echo ${key} | base64 -d > /etc/apk/keys/site.rsa.pub`);
}

test("the live guest only accepts the candidate index with its test key", async ({ page }) => {
  await page.goto("/?webgl=0");
  const input = await waitForShell(page);
  // apk update can succeed with an untrusted index. Ask for a package
  // available only from the candidate, without modifying the live system.
  const probe = "apk --no-cache add --simulate lowland-boot";
  await run(input, `${probe} || printf 'candidate-%s\\n' rejected`);
  await expectOutput(page, /UNTRUSTED signature/, { timeout: 30_000 });
  await expectOutput(page, /^candidate-rejected$/m);

  await trustCandidate(input);
  await run(input, `${probe} && printf 'candidate-%s\\n' verified`);
  await expectOutput(page, /^candidate-verified$/m, { timeout: 30_000 });
});

test("boots and formats a blank persistent disk into the canonical system", async ({
  browserName,
  page,
}) => {
  test.skip(browserName === "firefox", "persistent installation is not supported in Firefox");
  test.setTimeout(300_000);
  const rootfsRequests = [];
  page.on("pageerror", (error) => console.log(`browser error: ${error.stack ?? error}`));
  page.on("request", (request) => {
    if (/\/rootfs-[^/]+\.erofs$/.test(new URL(request.url()).pathname)) {
      rootfsRequests.push(request.headers());
    }
  });

  await page.goto("/?webgl=0");
  const input = await waitForGuest(page);
  await expectOutput(page, /Run install-lowland to install this machine locally\./);
  await run(input, "printf 'overlay-%s\\n' write-ok > /live-write-test; cat /live-write-test");
  await expectOutput(page, /^overlay-write-ok$/m);

  await run(input, "mount | grep ' on / type overlay'");
  await expectOutput(page, /^\S+ on \/ type overlay /m);

  await run(
    input,
    "magic=$(dd if=/dev/vdb bs=1 skip=1080 count=2 2>/dev/null | od -An -tx1 | tr -d ' \\n'); test -b /dev/vdb && test \"$magic\" != 53ef && printf 'install-disk-%s\\n' blank",
  );
  await expectOutput(page, /^install-disk-blank$/m);

  await trustCandidate(input);
  await run(input, "install-lowland");
  await expectOutput(page, /Installation complete\./, { timeout: 120_000 });

  const liveRootfsRequests = rootfsRequests.length;
  await page.reload();
  const installedInput = await waitForGuest(page);
  await run(
    installedInput,
    "mount | grep ' on / type ext4 (rw'; printf 'installed-root-%s\\n' ready",
  );
  await expectOutput(page, /^\S+ on \/ type ext4 \(rw/m, { timeout: 15_000 });
  await expectOutput(page, /^installed-root-ready$/m);

  await run(
    installedInput,
    "printf user-customized > /boot/index.html; apk fix --reinstall lowland-boot && grep -qx user-customized /boot/index.html && test -f /boot/index.html.apk-new && printf 'protected-boot-%s\\n' ok",
  );
  await expectOutput(page, /^protected-boot-ok$/m, { timeout: 60_000 });

  expect(rootfsRequests).toHaveLength(liveRootfsRequests);
  expect(rootfsRequests.some((headers) => headers.range?.startsWith("bytes="))).toBe(true);
});

test("falls back to live-only mode when persistent storage is unavailable", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(StorageManager.prototype, "getDirectory", {
      configurable: true,
      value: async () => {
        throw new DOMException("Security error when calling GetDirectory", "SecurityError");
      },
    });
  });

  const dialogs = [];
  page.on("dialog", async (dialog) => {
    dialogs.push(dialog.message());
    await dialog.dismiss();
  });
  await page.goto("/?webgl=0&handoff=slow&cmdline=lowland.test%3Da%2Bb");
  await expect(page.locator("[data-terminal-placeholder]")).toBeVisible();
  await expect(page.locator("[data-terminal-placeholder]")).toHaveCount(0);
  await expect(page.locator("[data-terminal]")).toBeVisible();
  await expect(page.locator(".xterm-rows")).toContainText("Loading Lowland Linux");

  const input = await waitForShell(page);
  expect(await terminalText(page)).not.toContain("install-lowland");

  await run(
    input,
    "! grep -qw 'lowland.install=1' /proc/cmdline && grep -qw 'lowland.test=a+b' /proc/cmdline && ! grep -q ' /boot virtiofs ' /proc/mounts && printf 'live-only-%s\\n' ready",
  );
  await expectOutput(page, /^live-only-ready$/m);
  expect(dialogs).toEqual([]);
});
