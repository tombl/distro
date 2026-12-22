import { expect, test } from "./opfs.ts";

test("connects two independent switches over a browser message channel", async ({ page }) => {
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof window.ethernetPeers)).toBe("function");
  expect(await page.evaluate(() => window.ethernetPeers())).toBe("Hello from the other guest\n");
});

test("boots the lowland Linux facade with an OPFS mount and a terminal", async ({ page }) => {
  page.on("console", (message) => console.log(`[browser] ${message.text()}`));
  page.on("pageerror", (error) => console.error(`[browser] ${error.stack ?? error}`));

  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof window.lowlandLinux)).toBe("function");
  expect(await page.evaluate(() => window.lowlandLinux())).toEqual({
    status: { code: 0, signal: null, success: true },
    stdout: "Linux\n/\nfrom the page\n",
    stderr: "",
    persisted: "from the guest\n",
    terminal: {
      status: { code: 0, signal: null, success: true },
      stdout: "30 100\r\n",
    },
  });
});
