import { expect, test } from "@playwright/test";

// Hold enough live children to distinguish a single image per process
// from a copy of the parent plus the child, even as workers are reclaimed.
const processes = 8;

test("holds one memory reservation per spawned background process", async ({ page }) => {
  page.on("console", (message) => console.log(`[browser] ${message.text()}`));
  page.on("pageerror", (error) => console.error(`[browser] ${error.stack ?? error}`));

  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof window.processReservations)).toBe("function");
  const result = await page.evaluate((count) => window.processReservations(count), processes);
  expect(result.stderr).toBe("");
  expect(result.status).toEqual({ code: 0, signal: null, success: true });
  expect(result.stdout).toContain("ready\n");
  if (result.idle === undefined || result.held === undefined) {
    throw new Error("guest exited before both memory measurements");
  }
  const perProcess = (result.idle - result.held) / processes;
  console.log(
    JSON.stringify({
      test: "process-reservations",
      processes,
      idle: result.idle,
      held: result.held,
      perProcess,
    }),
  );

  expect(perProcess).toBeGreaterThan(0.5);
  expect(perProcess).toBeLessThan(1.5);
});
