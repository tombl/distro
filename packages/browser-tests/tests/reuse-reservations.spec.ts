import { expect, test } from "@playwright/test";

// What the machine lets reused workers hold, in the browser.
const heldMemories = 8;

test("reused workers hold a bounded number of memory reservations", async ({ page }) => {
  page.on("console", (message) => console.log(`[browser] ${message.text()}`));
  page.on("pageerror", (error) => console.error(`[browser] ${error.stack ?? error}`));

  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof window.reuseReservations)).toBe("function");
  const result = await page.evaluate((processes) => window.reuseReservations(processes), 100);
  console.log(JSON.stringify({ test: "reuse-reservations", ...result }));

  expect(result.stderr).toBe("");
  expect(result.status).toEqual({ code: 0, signal: null, success: true });
  // Allow one more for a reservation whose worker is still being reclaimed.
  expect(result.before - result.after).toBeLessThanOrEqual(heldMemories + 1);
});
