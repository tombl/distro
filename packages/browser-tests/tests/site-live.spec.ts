import type { Locator, Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { expect, test } from "./opfs.ts";

// The deployed site, from the config's second web server.
test.use({ baseURL: process.env.SITE_BASE_URL, largeDisk: true });

function workspace(page: Page) {
  return page.frameLocator('iframe[title="Guest session"]');
}

// Exercise the guest terminal as a user would. No page-global xterm handle
// or access to another origin's JavaScript objects is required.
function terminal(page: Page) {
  return workspace(page).frameLocator("article iframe").first();
}
async function terminalText(page: Page) {
  const lines = await terminal(page).locator(".xterm-rows > div").allTextContents();
  return lines.map((line) => line.replaceAll("\u00a0", " ").trimEnd()).join("\n");
}

// Commands print their markers through printf, so a pattern anchored to a
// whole line matches the output and never the echoed command.
function expectOutput(page: Page, pattern: RegExp, options?: { timeout: number }) {
  if (pattern.multiline) return expect.poll(() => terminalText(page), options).toMatch(pattern);
  // A status message can wrap at the pane edge, inside a word or at a space.
  // Rows lose their trailing spaces, so a space at the wrap may be missing.
  const wrapped = new RegExp(pattern.source.replaceAll(" ", " *"), pattern.flags);
  return expect
    .poll(async () => (await terminalText(page)).replaceAll("\n", ""), options)
    .toMatch(wrapped);
}

async function run(input: Locator, command: string) {
  await input.focus();
  await input.page().keyboard.insertText(command);
  // In Firefox this is a composition, whose length xterm reads in a timer. An
  // Enter before that sends as many characters as the last command had.
  await input.evaluate(() => new Promise((resolve) => setTimeout(resolve)));
  await input.press("Enter");
}

// Check readiness with a round trip through the shell. Retype a marker
// command until its output comes back.
async function waitForShell(page: Page) {
  const input = terminal(page).locator(".xterm-helper-textarea");
  await expect(input).toBeVisible({ timeout: 30_000 });
  const id = Math.random().toString(36).slice(2, 10);
  await expect(async () => {
    await run(input, `printf 'ready-%s\\n' ${id}`);
    await expectOutput(page, new RegExp(`^ready-${id}$`, "m"), { timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
  return input;
}

async function waitForGuest(page: Page) {
  const input = await waitForShell(page);
  await run(input, "grep -q ' /boot virtiofs ' /proc/mounts && printf 'boot-%s\\n' mounted");
  await expectOutput(page, /^boot-mounted$/m, { timeout: 30_000 });
  return input;
}

test.beforeEach(async ({ page }) => {
  page.on("requestfailed", (req) => {
    if (req.resourceType() === "document")
      console.warn("Document failed", req.url(), req.failure());
  });
  page.on("response", (response) => {
    if (response.request().resourceType() === "document" && response.status() >= 400)
      console.warn("Document failed", response.url(), response.status());
  });
  await page.route("https://assets.low.land/apk/**", async (route) => {
    const requested = new URL(route.request().url());
    const local = new URL(requested.pathname + requested.search, page.url());
    const response = await page.request.get(local.href);
    await route.fulfill({ response });
  });
});

// Supply the test trust root from the local fixture, independently of the
// package server. Only the live guest's temporary overlay changes.
async function trustCandidate(input: Locator) {
  const key = await readFile(new URL("../build/test.rsa.pub", import.meta.url), "base64");
  await run(input, `echo ${key} | base64 -d > /etc/apk/keys/site.rsa.pub`);
}

test("the live guest only accepts the candidate index with its test key", async ({ page }) => {
  await page.goto("/?webgl=0");
  const input = await waitForShell(page);
  // Opening the README narrows the terminal, which can leave part of apk's
  // progress bar on screen.
  await expect(workspace(page).locator('iframe[title="README.md"]')).toBeVisible();
  await expect(workspace(page).locator("[data-moving]")).toHaveCount(0);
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

test("the live system upgrades its packages from the repository", async ({ page }) => {
  await page.goto("/?webgl=0&live=1");
  const input = await waitForShell(page);
  await trustCandidate(input);
  // The repository has the image's own packages, and one that is newer.
  await run(input, "apk upgrade && printf 'upgrade-%s\\n' done");
  await expectOutput(page, /\(1\/1\) Upgrading lowland-workspace \(\S+-r0 -> \S+-r1\)/, {
    timeout: 30_000,
  });
  await expectOutput(page, /^upgrade-done$/m);
  // A version there would hold its package back.
  await run(input, "printf 'world-%s\\n' $(cat /etc/apk/world | tr '\\n' ,)");
  await expectOutput(page, /^world-[a-z0-9,-]+$/m);
});

test("closing the page asks first while Linux runs, and a reboot does not", async ({ page }) => {
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.type());
    void dialog.dismiss();
  });
  await page.goto("/?webgl=0&live=1");
  const input = await waitForShell(page);
  await page.close({ runBeforeUnload: true });
  await expect.poll(() => dialogs).toEqual(["beforeunload"]);
  await run(input, "printf 'still-%s\\n' running");
  await expectOutput(page, /^still-running$/m);

  const reloaded = page.waitForEvent("load");
  await run(input, "reboot");
  await reloaded;
  await waitForShell(page);
  expect(dialogs).toEqual(["beforeunload"]);
});

test("boots and formats a blank persistent disk into the canonical system", async ({ page }) => {
  test.setTimeout(300_000);
  let rootfsRequests = 0;
  page.on("pageerror", (error) => console.log(`browser error: ${error.stack ?? error}`));
  page.on("request", (request) => {
    if (/\/rootfs-[^/]+\.erofs$/.test(new URL(request.url()).pathname)) {
      rootfsRequests++;
    }
  });

  await page.goto("/?webgl=0");
  const input = await waitForGuest(page);
  await expect(page.locator("#boot")).toContainText("Booting live system");
  // The whole image is in memory, so the system outlives the network.
  await run(
    input,
    "find / -xdev -type f -exec cat {} + >/dev/null && printf 'read-%s\\n' everything",
  );
  await expectOutput(page, /^read-everything$/m);
  expect(rootfsRequests).toBe(1);
  await expect(workspace(page).locator('iframe[title="README.md"]')).toBeVisible();
  await run(input, "grep -q sysctl.vm.dirty /proc/cmdline || printf 'live-%s\\n' defaults");
  await expectOutput(page, /^live-defaults$/m);
  await expect(terminal(page).locator(".xterm-rows")).not.toContainText("Linux version");
  await run(input, "dmesg | grep 'Linux version'");
  await expectOutput(page, /Linux version [0-9]/);
  await run(input, "printf 'overlay-%s\\n' write-ok > /live-write-test; cat /live-write-test");
  await expectOutput(page, /^overlay-write-ok$/m);

  await run(input, "mount | grep ' on / type overlay'");
  await expectOutput(page, /^\S+ on \/ type overlay /m);
  await run(
    input,
    'printf \'console-%s-%s-%s\\n\' "$TERM" "$HOME" "$PWD"; . /etc/os-release; printf \'os-%s\\n\' "$ID"',
  );
  await expectOutput(page, /^console-xterm-256color-\/root-\/root$/m);
  await expectOutput(page, /^os-lowland$/m);

  await run(
    input,
    "magic=$(dd if=/dev/vdb bs=1 skip=1080 count=2 2>/dev/null | od -An -tx1 | tr -d ' \\n'); test -b /dev/vdb && test \"$magic\" != 53ef && printf 'install-disk-%s\\n' blank",
  );
  await expectOutput(page, /^install-disk-blank$/m);

  await trustCandidate(input);
  await run(input, "install-lowland");
  await expectOutput(page, /Installation complete\./, { timeout: 120_000 });

  expect(await diskSize(page)).toBe(128 * 1024 ** 2);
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
    "grep -q ' / ext4 .*commit=1[ ,]' /proc/mounts && grep -qx 50 /proc/sys/vm/dirty_expire_centisecs && grep -qx 50 /proc/sys/vm/dirty_writeback_centisecs && printf 'writeback-%s\\n' active",
  );
  await expectOutput(page, /^writeback-active$/m);

  await run(
    installedInput,
    'test "$PWD" = /root && test "$TERM" = xterm-256color && grep -qx ID=lowland /etc/os-release && printf \'installed-env-%s\\n\' ok',
  );
  await expectOutput(page, /^installed-env-ok$/m);

  // Without its own boot files, the system starts from the site's.
  await run(installedInput, "apk del lowland-boot && sync && printf 'boot-%s\\n' removed");
  await expectOutput(page, /^boot-removed$/m, { timeout: 60_000 });
  await page.reload();
  await waitForGuest(page);
  await expect(page.locator("#boot")).toContainText("Booting from local disk");
  await run(installedInput, "apk add lowland-boot && printf 'boot-%s\\n' restored");
  await expectOutput(page, /^boot-restored$/m, { timeout: 60_000 });

  await run(
    installedInput,
    "printf user-customized > /boot/index.html; apk fix --reinstall lowland-boot && grep -qx user-customized /boot/index.html && test -f /boot/index.html.apk-new && printf 'protected-boot-%s\\n' ok",
  );
  await expectOutput(page, /^protected-boot-ok$/m, { timeout: 60_000 });

  expect(rootfsRequests).toBe(1);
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

  const dialogs: string[] = [];
  page.on("dialog", async (dialog) => {
    dialogs.push(dialog.message());
    await dialog.dismiss();
  });
  await page.goto("/?webgl=0&handoff=slow&cmdline=lowland.test%3Da%2Bb");
  await expect(page.locator("#boot")).toContainText("Lowland Linux");
  await expect(page.locator("#boot")).toBeHidden({ timeout: 30_000 });
  const input = await waitForShell(page);
  expect(await terminalText(page)).not.toContain("install-lowland");
  await expect(page.locator("#boot")).toContainText("Local storage unavailable.");

  await run(
    input,
    "test ! -b /dev/vdb && grep -qw 'lowland.test=a+b' /proc/cmdline && ! grep -q ' /boot virtiofs ' /proc/mounts && printf 'live-only-%s\\n' ready",
  );
  await expectOutput(page, /^live-only-ready$/m);
  expect(dialogs).toEqual([]);
});

async function diskSize(page: Page) {
  return page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    return (await (await root.getFileHandle("root.ext4")).getFile()).size;
  });
}

test("keeps a custom disk size across retry, reboot and recovery", async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto("/?webgl=0");
  const input = await waitForGuest(page);
  expect(await diskSize(page)).toBe(0);

  // An untrusted index must fail inside the actual installer. A partly
  // populated /boot on the next navigation must still select the live image.
  await run(input, "install-lowland --size 192M || printf 'install-%s\\n' rejected");
  await expectOutput(page, /UNTRUSTED signature/, { timeout: 90_000 });
  await expectOutput(page, /^install-rejected$/m);
  await run(
    input,
    "printf broken > /boot/index.html; printf broken > /boot/boot.json; printf 'incomplete-%s\\n' boot",
  );
  await expectOutput(page, /^incomplete-boot$/m);
  await page.reload();
  const retry = await waitForGuest(page);
  await expectOutput(page, /install-lowland --retry/);
  await run(retry, "install-lowland");
  await expectOutput(page, /unfinished installation, use install-lowland --retry/);
  await trustCandidate(retry);
  await run(retry, "touch /temporary && install-lowland --retry");
  await expectOutput(page, /Installation complete. Run reboot to start from disk/, {
    timeout: 120_000,
  });
  expect(await diskSize(page)).toBe(192 * 1024 ** 2);
  await Promise.all([
    page.waitForEvent("framenavigated", {
      predicate: (frame) => frame === page.mainFrame(),
      timeout: 45_000,
    }),
    run(retry, "reboot"),
  ]);
  const installed = await waitForGuest(page);
  await expect(page.locator("#boot")).toContainText("Booting from local disk");
  expect(await terminalText(page)).not.toContain("install-lowland");
  expect(await diskSize(page)).toBe(192 * 1024 ** 2);
  await run(installed, 'echo "$(( $(cat /sys/class/block/vda/size) / 2048 )) MiB"');
  await expectOutput(page, /^192 MiB$/m);
  await checkBusyDisk(page);
  await run(installed, "test ! -e /temporary && echo saved >/my-file && printf 'fresh-%s\\n' disk");
  await expectOutput(page, /^fresh-disk$/m);
  await run(
    installed,
    `echo '{"cpus":1,"cmdline":["lowland.config=local"]}' >/boot/boot.json && sync && poweroff`,
  );
  await expect(page.locator("#boot")).toContainText("Linux stopped", { timeout: 35_000 });

  await page.goto("/?live=1&webgl=0");
  const live = await waitForShell(page);
  await expect(page.locator("#boot")).toContainText("Local disk offline.");
  await run(
    live,
    "test ! -b /dev/vdb && test ! -e /my-file && ! grep -q ' /boot ' /proc/mounts && printf 'disk-%s\\n' offline",
  );
  await expectOutput(page, /^disk-offline$/m);
  await page.goto("/?webgl=0");
  const back = await waitForGuest(page);
  await expect(page.locator("#boot")).toContainText("Booting from local disk");
  await run(
    back,
    'grep -qw lowland.config=local /proc/cmdline && test "$(cat /sys/devices/system/cpu/online)" = 0 && cat /my-file',
  );
  await expectOutput(page, /^saved$/m);
});

for (const sizeMiB of [0, 256]) {
  test(`retries an interrupted installation with a ${sizeMiB} MiB file`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto("/?live=1&webgl=0");
    await waitForShell(page);
    await page.evaluate(
      async (size) => {
        const root = await navigator.storage.getDirectory();
        const boot = await root.getDirectoryHandle("boot", { create: true });
        await boot.getDirectoryHandle(".installing", { create: true });
        const handle = await root.getFileHandle("root.ext4", { create: true });
        if (size) {
          const file = await handle.createWritable();
          await file.write("partly installed");
          await file.truncate(size);
          await file.close();
        }
      },
      sizeMiB * 1024 ** 2,
    );

    await page.goto("/?webgl=0");
    const input = await waitForGuest(page);
    await expectOutput(page, /install-lowland --retry/);
    expect(await diskSize(page)).toBe(sizeMiB * 1024 ** 2);
    await trustCandidate(input);
    await run(input, "install-lowland --retry");
    await expectOutput(page, /Installation complete\./, { timeout: 120_000 });
    await page.reload();
    await waitForGuest(page);
    await expect(page.locator("#boot")).toContainText("Booting from local disk");
    expect(await diskSize(page)).toBe((sizeMiB || 128) * 1024 ** 2);
  });
}

// Each machine needs its own workspace origin, or one tab shows the other's.
async function workspacePort(page: Page) {
  return /localhost:(\d+)\/workspace/.exec((await page.locator("#boot").textContent())!)![1];
}

async function checkBusyDisk(page: Page) {
  const other = await page.context().newPage();
  try {
    await other.goto("/?webgl=0");
    const input = await waitForShell(other);
    await expect(other.locator("#boot")).toContainText("Local disk in use in another tab.");
    expect(await terminalText(other)).not.toContain("install-lowland");
    expect(await workspacePort(other)).not.toBe(await workspacePort(page));
    await run(
      input,
      "test ! -b /dev/vdb && ! grep -q ' /boot ' /proc/mounts && printf 'other-%s\\n' live",
    );
    await expectOutput(other, /^other-live$/m);
  } finally {
    await other.close();
  }
}

test("a second tab runs live without access to the first tab's disk", async ({ page }) => {
  await page.goto("/?webgl=0");
  await waitForGuest(page);
  await checkBusyDisk(page);
  await expect(workspace(page).locator('iframe[title="README.md"]')).toBeVisible();
});

test("a guest can supply its own boot page", async ({ page }) => {
  await page.goto("/?webgl=0");
  const input = await waitForGuest(page);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await run(
    input,
    "echo '<p>guest boot page</p>' > /boot/index.html && sync && printf 'boot-%s\\n' written",
  );
  await expectOutput(page, /^boot-written$/m);
  await page.reload();
  await expect(page.locator("p")).toHaveText("guest boot page");
});

async function liveDisk(page: Page) {
  await page.goto("/?webgl=0");
  const input = await waitForGuest(page);
  const disk = page.workers().find((worker) => worker.url().endsWith("/opfs-disk-worker.js"));
  if (!disk) throw new Error("missing OPFS disk worker");
  return { input, disk };
}

test("rejects an oversized disk and accepts a smaller one in the same session", async ({
  page,
}) => {
  const { input, disk } = await liveDisk(page);
  await disk.evaluate(() => {
    navigator.storage.estimate = async () => ({ quota: 2100 * 1024 ** 2, usage: 2000 * 1024 ** 2 });
    const Handle = Reflect.get(globalThis, "FileSystemSyncAccessHandle");
    const truncate = Handle.prototype.truncate;
    Handle.prototype.truncate = function (size: number) {
      // 64 MiB and its trial allocation with 16 MiB for /boot.
      if (size > 80 * 1024 ** 2) throw new Error("Tried to allocate an oversized disk");
      return truncate.call(this, size);
    };
  });
  await run(input, "install-lowland --size 2G || printf 'size-%s\\n' rejected");
  await expectOutput(
    page,
    /requested 2048 MiB disk exceeds browser storage quota \(100 MiB available/,
  );
  await expectOutput(page, /^size-rejected$/m);
  await run(input, "test ! -e /boot/.installing && printf 'disk-%s\\n' unmarked");
  await expectOutput(page, /^disk-unmarked$/m);
  expect(await diskSize(page)).toBe(0);

  await trustCandidate(input);
  await run(input, "install-lowland --size 64M");
  await expectOutput(page, /Installation complete\./, { timeout: 120_000 });
  expect(await diskSize(page)).toBe(64 * 1024 ** 2);
});

// Chromium contexts are off the record unless a test asks for a large disk.
// Their real quota is a fraction of RAM, but pages see usage + 10 GiB.
test.describe("with Chromium's incognito quota", () => {
  test.use({ largeDisk: false });

  test("a disk beyond the real quota is refused before installation starts", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "only Chromium hides its incognito quota");
    test.setTimeout(240_000);
    const { input } = await liveDisk(page);
    const cdp = await page.context().newCDPSession(page);
    const real = await cdp.send("Storage.getUsageAndQuota", { origin: new URL(page.url()).origin });
    const reported = await page.evaluate(() => navigator.storage.estimate());
    const MiB = 1024 ** 2;
    const size = Math.max(64, Math.ceil((real.quota - real.usage) / MiB));
    test.skip(
      (size + 16) * MiB > reported.quota! - reported.usage!,
      "this machine's incognito quota is too close to the reported quota",
    );

    await run(input, `install-lowland --size ${size}M || printf 'size-%s\\n' rejected`);
    await expectOutput(
      page,
      new RegExp(
        `cannot allocate a ${size} MiB disk with 16 MiB for /boot: not enough browser storage`,
      ),
    );
    await expectOutput(page, /^size-rejected$/m);
    await run(input, "test ! -e /boot/.installing && printf 'disk-%s\\n' unmarked");
    await expectOutput(page, /^disk-unmarked$/m);
    expect(await diskSize(page)).toBe(0);

    await trustCandidate(input);
    await run(input, "install-lowland");
    await expectOutput(page, /Installation complete\./, { timeout: 120_000 });
    expect(await diskSize(page)).toBe(128 * MiB);
  });
});

// The installer checks the allocation first, but any write can allocate a
// blank disk. These live-session writes bypass the installer.
test("a disk allocation failure fails the write", async ({ page }) => {
  const { input, disk } = await liveDisk(page);
  // Fail the first allocation in the running worker, after its handle is open.
  await disk.evaluate(() => {
    const Handle = Reflect.get(globalThis, "FileSystemSyncAccessHandle");
    Handle.prototype.truncate = () => {
      throw new DOMException("No space for the disk", "QuotaExceededError");
    };
  });
  await run(input, "printf x | dd of=/dev/vdb conv=notrunc 2>/dev/null; sync");
  // A failed write fails only that request: the guest sees an I/O error.
  await run(input, "dmesg | grep 'I/O error'");
  await expectOutput(page, /I\/O error, dev vdb/, { timeout: 60_000 });
  expect(await diskSize(page)).toBe(0);
});

test("a silent allocation failure fails the write before writing", async ({ page }) => {
  const { input, disk } = await liveDisk(page);
  await disk.evaluate(() => {
    const Handle = Reflect.get(globalThis, "FileSystemSyncAccessHandle");
    Handle.prototype.truncate = () => {};
    Handle.prototype.write = () => {
      Reflect.set(globalThis, "wroteUnallocated", true);
      throw new Error("Wrote to an unallocated disk");
    };
  });
  await run(input, "printf x | dd of=/dev/vdb conv=notrunc 2>/dev/null; sync");
  await run(input, "dmesg | grep 'I/O error'");
  await expectOutput(page, /I\/O error, dev vdb/, { timeout: 60_000 });
  expect(await disk.evaluate(() => Reflect.get(globalThis, "wroteUnallocated") ?? false)).toBe(
    false,
  );
  expect(await diskSize(page)).toBe(0);
});

test("the installer leaves a disk written during the live session alone", async ({ page }) => {
  await page.goto("/?webgl=0");
  const input = await waitForGuest(page);
  await run(
    input,
    "printf keepme | dd of=/dev/vdb bs=1 seek=1048577 conv=notrunc 2>/dev/null && install-lowland",
  );
  await expectOutput(page, /refusing to format it/, { timeout: 30_000 });
  await run(
    input,
    'test ! -e /boot/.installing && test "$(dd if=/dev/vdb bs=1 skip=1048577 count=6 2>/dev/null)" = keepme && printf "disk-%s\\n" preserved',
  );
  await expectOutput(page, /^disk-preserved$/m);
  await page.reload();
  await waitForShell(page);
  await expect(page.locator("#boot")).toContainText("Existing disk kept offline.");
});

test("a nonempty disk without a boot tree is kept offline", async ({ page }) => {
  await page.goto("/?live=1&webgl=0");
  await waitForShell(page);
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle("root.ext4", { create: true });
    const file = await handle.createWritable();
    await file.seek(1024 * 1024 + 1);
    await file.write("keep me");
    await file.close();
  });
  await page.goto("/?webgl=0");
  await waitForShell(page);
  await expect(page.locator("#boot")).toContainText("Existing disk kept offline.");
  expect(await terminalText(page)).not.toContain("install-lowland");
  expect(
    await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const file = await (await root.getFileHandle("root.ext4")).getFile();
      return file.slice(1024 * 1024 + 1).text();
    }),
  ).toBe("keep me");
});

// Exercise the files through the active service worker on the second boot.
// Both boot paths should launch into the same installed browser app.
async function checkManifest(page: Page) {
  const manifest = await page.evaluate(async () => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]')!;
    const response = await fetch(link.href);
    const { id, start_url, display, icons } = await response.json();
    const sizes = await Promise.all(
      icons.map(async ({ src }: { src: string }) => {
        const image = new Image();
        image.src = src;
        await image.decode();
        return [image.naturalWidth, image.naturalHeight];
      }),
    );
    return { id, start_url, display, sizes };
  });
  expect(manifest).toEqual({
    id: "/",
    start_url: "/",
    display: "standalone",
    sizes: [
      [192, 192],
      [512, 512],
      [512, 512],
    ],
  });
}

async function openInstaller(page: Page) {
  const desk = workspace(page);
  await desk.getByRole("button", { name: "Commands", exact: true }).click();
  await desk.getByRole("option", { name: /Install Lowland to disk/ }).click();
  return desk.frameLocator('iframe[title="Installer"]');
}

// Stand in for the browser's answers. The installer sees only these.
async function answerPersist(page: Page, answers: boolean[] | null) {
  await page.addInitScript((answers) => {
    Object.assign(StorageManager.prototype, {
      persisted: answers && (async () => false),
      persist: answers && (async () => (answers.length > 1 ? answers.shift() : answers[0])),
    });
  }, answers);
}

test("a browser that won't promise to keep the disk offers what can help", async ({ page }) => {
  await answerPersist(page, [false, true]);
  await page.goto("/?webgl=0");
  await waitForGuest(page);
  await page.evaluate(() => {
    const event = new Event("beforeinstallprompt");
    dispatchEvent(Object.assign(event, { prompt: async () => ({ outcome: "accepted" }) }));
  });
  const installer = await openInstaller(page);
  const install = installer.getByRole("button", { name: "Install", exact: true });
  await expect(installer.locator("#advice")).toBeHidden();
  await install.click();
  await expect(installer.locator("#advice")).toContainText("may delete the disk later");
  await expect(installer.getByRole("button", { name: "Install anyway" })).toBeEnabled();
  expect(await diskSize(page)).toBe(0);

  await installer.getByRole("button", { name: "Add Lowland as an app" }).click();
  await expect(installer.locator("#status")).toHaveText("Your browser will keep the disk.");
  await expect(installer.locator("#advice")).toBeHidden();
  await expect(install).toBeEnabled();
});

test("a refused or missing promise doesn't prevent installing", async ({ page }) => {
  test.setTimeout(300_000);
  for (const answers of [[false], null]) {
    await answerPersist(page, answers);
    await page.goto("/?webgl=0");
    await trustCandidate(await waitForGuest(page));
    const installer = await openInstaller(page);
    await installer.getByRole("button", { name: "Install", exact: true }).click();
    if (answers) {
      await expect(installer.getByRole("button", { name: "Add Lowland" })).toBeHidden();
      await installer.getByRole("button", { name: "Install anyway" }).click();
    }
    await expect(installer.getByRole("button", { name: "Restart from disk" })).toBeVisible({
      timeout: 120_000,
    });
    await page.goto("/?live=1&webgl=0");
    await waitForShell(page);
    await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      for await (const name of root.keys()) await root.removeEntry(name, { recursive: true });
    });
  }
});

test("the installer stops before a disk that can't fit or be stored", async ({ page }) => {
  const { disk } = await liveDisk(page);
  await disk.evaluate(() => {
    navigator.storage.estimate = async () => ({ quota: 90 * 1024 ** 2, usage: 0 });
  });
  let installer = await openInstaller(page);
  // The usual size doesn't fit here, but the smallest does.
  await expect(installer.getByLabel("Disk size")).toHaveValue("64");

  await page.reload();
  await waitForGuest(page);
  const next = page.workers().findLast((worker) => worker.url().endsWith("/opfs-disk-worker.js"))!;
  await next.evaluate(() => {
    navigator.storage.estimate = async () => ({ quota: 70 * 1024 ** 2, usage: 0 });
  });
  installer = await openInstaller(page);
  await expect(installer.locator("#summary")).toContainText("isn’t enough browser storage");
  await expect(installer.getByRole("button", { name: "Install" })).toHaveCount(0);

  await page.addInitScript(() => {
    StorageManager.prototype.getDirectory = async () => {
      throw new DOMException("Security error when calling GetDirectory", "SecurityError");
    };
  });
  await page.goto("/?webgl=0");
  await waitForShell(page);
  installer = await openInstaller(page);
  await expect(installer.locator("#summary")).toContainText("won’t let Lowland store a disk");
  await expect(installer.getByRole("button", { name: "Install" })).toHaveCount(0);
});

test("an app without a disk opens the installer beside its shell", async ({ page }) => {
  await answerPersist(page, [false]);
  await page.addInitScript(() => {
    const real = window.matchMedia;
    window.matchMedia = (query) =>
      query === "(display-mode: standalone)" ? real("all") : real.call(window, query);
  });
  await page.goto("/?webgl=0");
  await waitForGuest(page);
  const installer = workspace(page).frameLocator('iframe[title="Installer"]');
  await installer.getByRole("button", { name: "Install", exact: true }).click();
  await expect(installer.locator("#advice")).toContainText("Keep copies of anything important");
});

test("live workspace opens linked documentation and installs to disk from the palette", async ({
  page,
}) => {
  test.setTimeout(210_000);
  await answerPersist(page, [true]);
  await page.goto("/");
  const input = await waitForGuest(page);
  await checkManifest(page);
  const desk = workspace(page);
  const preview = desk.frameLocator("article iframe").nth(1);
  const markdown = preview.frameLocator('iframe[title="Markdown"]');
  await expect(markdown.getByRole("heading", { name: "Lowland", exact: true })).toBeVisible();
  await markdown.getByRole("link", { name: "The workspace", exact: true }).click();
  await expect(markdown.getByRole("heading", { name: "The workspace", exact: true })).toBeVisible();
  await markdown.getByRole("link", { name: "Shell recipes", exact: true }).first().click();
  await expect(markdown.getByRole("heading", { name: "Shell recipes", exact: true })).toBeVisible();
  await markdown.getByRole("link", { name: "Home", exact: true }).click();
  await markdown.getByRole("link", { name: "install Lowland to disk" }).first().click();
  await preview.getByRole("button", { name: "Back", exact: true }).click();
  await expect(markdown.getByRole("heading", { name: "Lowland", exact: true })).toBeVisible();
  await trustCandidate(input);
  const installer = await openInstaller(page);
  await installer.getByLabel("Disk size").fill("144");
  await installer.getByRole("button", { name: "Install", exact: true }).click();
  const restart = installer.getByRole("button", { name: "Restart from disk" });
  await expect(restart).toBeVisible({ timeout: 120_000 });
  expect(await diskSize(page)).toBe(144 * 1024 ** 2);
  await Promise.all([
    page.waitForEvent("framenavigated", (frame) => frame === page.mainFrame()),
    restart.click(),
  ]);
  const installed = await waitForGuest(page);
  await checkManifest(page);
  await expect(workspace(page).locator("article")).toHaveCount(1);
  await run(
    installed,
    "test -f /usr/share/doc/lowland/recipes/files.md && test -f /boot/boot.json && printf 'workspace-%s\\n' installed",
  );
  await expectOutput(page, /^workspace-installed$/m);

  // What Edit says is saved outlasts a reload right after it.
  await run(installed, "echo first > task; sync; edit task");
  const editor = workspace(page).frameLocator('iframe[title^="task"]');
  await editor.locator(".cm-content").click();
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText("second");
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editor.locator("output")).toHaveText("Saved");
  await page.reload();
  await run(await waitForGuest(page), "echo saved-$(cat task)");
  await expectOutput(page, /^saved-second$/m);
});
