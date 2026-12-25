import { expect, test } from "@playwright/test";

// As in Safari before 27.3 and Firefox before 141. The symbols themselves
// cannot be deleted or replaced, so Symbol gets a stand-in without them.
function hideDisposalSymbols() {
  const original = Symbol;
  const standIn = (description) => original(description);
  Object.setPrototypeOf(standIn, original);
  Object.defineProperties(standIn, {
    dispose: { value: undefined },
    asyncDispose: { value: undefined },
  });
  globalThis.Symbol = standIn;
}

test("runs a guest without Symbol.dispose and Symbol.asyncDispose", async ({ page }) => {
  page.on("console", (message) => console.log(`[browser] ${message.text()}`));
  page.on("pageerror", (error) => console.error(`[browser] ${error.stack ?? error}`));

  await page.addInitScript(hideDisposalSymbols);
  await page.goto("/");
  await expect
    .poll(() => page.evaluate(() => typeof globalThis.filesAndProcesses))
    .toBe("function");

  const result = await page.evaluate(() => globalThis.filesAndProcesses());
  expect(result.names).toEqual(expect.arrayContaining(["a", "b"]));
  expect(result.text).toBe("cont");
  expect(result.path).toBe("/tmp/b");
  expect(result.signal).toBe("SIGKILL");
});
