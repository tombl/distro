import { expect, test } from "@playwright/test";

const MIB = 2 ** 20;

test("a machine keeps to its share of the page's address space", async ({ page }) => {
  page.on("pageerror", (error) => console.error(`[browser] ${error.stack ?? error}`));
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof window.memoryBudget)).toBe("function");
  const budget = 16 * 1024 * MIB;
  const memory = 1024 * MIB;
  const result = await page.evaluate(([budget, memory]) => window.memoryBudget(budget!, memory!), [
    budget,
    memory,
  ] as const);
  console.log(JSON.stringify({ test: "memory-budget", ...result }));

  const figure = (name: string) => Number(new RegExp(`${name} (\\d+)`).exec(result.stdout)?.[1]);
  // The shell stops at the first program the kernel refuses.
  expect(result.stderr).toContain("Out of memory");
  const reserved = figure("held Committed_AS:") * 1024 + memory;
  expect(reserved).toBeLessThanOrEqual(budget);
  expect(reserved).toBeGreaterThan(budget - 1024 * MIB);
  // Every program's memory came out of the machine's.
  const programs = (figure("held Committed_AS:") - figure("idle Committed_AS:")) / (256 * 1024);
  expect(figure("idle MemFree:") - figure("held MemFree:")).toBeGreaterThan(programs * 8 * 1024);
  // A program that outgrows its group fails, and the machine carries on.
  expect(result.boxed.stdout).toMatch(/status [1-9]/);
  const peak = Number(/peak (\d+)/.exec(result.boxed.stdout)?.[1]);
  expect(peak).toBeGreaterThan(40 * MIB);
  expect(peak).toBeLessThanOrEqual(48 * MIB);
});
