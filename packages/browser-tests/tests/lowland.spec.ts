import { expect, test } from "@playwright/test";
import { test as opfs } from "./opfs.ts";

test("connects two independent switches over a browser message channel", async ({ page }) => {
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof window.ethernetPeers)).toBe("function");
  expect(await page.evaluate(() => window.ethernetPeers())).toBe("Hello from the other guest\n");
});

opfs("shares an OPFS directory into the guest and runs a terminal", async ({ page }) => {
  page.on("console", (message) => console.log(`[browser] ${message.text()}`));
  page.on("pageerror", (error) => console.error(`[browser] ${error.stack ?? error}`));

  await page.goto("/");
  await expect
    .poll(() => page.evaluate(() => typeof window.sharedDirectoryTerminal))
    .toBe("function");
  expect(await page.evaluate(() => window.sharedDirectoryTerminal())).toEqual({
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
