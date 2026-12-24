import { expect, test } from "@playwright/test";

// Safari before 27.3 and Firefox before 141 have neither Symbol.dispose nor
// Symbol.asyncDispose. They cannot be deleted, so Symbol gets a stand-in.
function hide() {
  const original = Symbol;
  const stand_in = (description?: string) => original(description);
  for (const key of Reflect.ownKeys(original)) {
    if (key === "dispose" || key === "asyncDispose") continue;
    Object.defineProperty(stand_in, key, Object.getOwnPropertyDescriptor(original, key)!);
  }
  Object.assign(globalThis, { Symbol: stand_in });
}

test("runs in a browser without the disposal symbols", async ({ page }) => {
  page.on("console", (message) => console.log(`[browser] ${message.text()}`));
  page.on("pageerror", (error) => console.error(`[browser] ${error.stack ?? error}`));

  let workers = 0;
  await page.addInitScript(hide);
  await page.route("**/dist/machine/worker.js", async (route) => {
    const response = await route.fetch();
    workers++;
    await route.fulfill({ response, body: `(${hide})();\n${await response.text()}` });
  });
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof window.bootSmoke)).toBe("function");
  // The library runs without the global symbols and does not define them.
  expect(await page.evaluate(() => [Symbol.dispose, Symbol.asyncDispose])).toEqual([
    undefined,
    undefined,
  ]);
  expect((await page.evaluate(() => window.bootSmoke())).stdout).toContain("Linux");
  expect(await page.evaluate(() => window.openFile())).toBe("read this");
  expect(workers).toBeGreaterThan(0);
});
