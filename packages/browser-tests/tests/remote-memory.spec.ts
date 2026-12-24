import { expect, test } from "@playwright/test";

// Chromium-only and missing from TypeScript's DOM library.
declare global {
  interface Performance {
    measureUserAgentSpecificMemory?(): Promise<{ bytes: number }>;
  }
}

test("reads live process metadata with one logical CPU", async ({ page }) => {
  page.on("console", (message) => console.log(`[browser] ${message.text()}`));
  page.on("pageerror", (error) => console.error(`[browser] ${error.stack ?? error}`));

  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof window.remoteMemoryMetadata)).toBe("function");
  const result = await page.evaluate(() => window.remoteMemoryMetadata());

  expect(result.stderr).toBe("");
  expect(result.status).toEqual({ code: 0, signal: null, success: true });
  expect(result.stdout).toContain("cmdline=sleep 30 ");
  expect(result.stdout).toContain("environ=MARKER=remote-vm-environ");
  expect(result.stdout).toMatch(/auxv=[1-9][0-9]*/);
});

test("reclaims process workers after remote-memory churn", async ({ page }) => {
  page.on("console", (message) => console.log(`[browser] ${message.text()}`));
  page.on("pageerror", (error) => console.error(`[browser] ${error.stack ?? error}`));

  const memorySample = async (stage: string) => {
    const bytes = await page.evaluate(async () => {
      const measure = performance.measureUserAgentSpecificMemory;
      if (typeof measure !== "function") return null;
      try {
        return (await measure.call(performance)).bytes;
      } catch {
        return null;
      }
    });
    console.log(JSON.stringify({ test: "remote-memory-lifecycle", stage, memoryBytes: bytes }));
  };
  const workerCount = () => page.workers().length;
  const settledWorkerCount = async () => {
    let previous: number | undefined;
    let stable = 0;
    await expect
      .poll(
        () => {
          const current = workerCount();
          stable = current === previous ? stable + 1 : 0;
          previous = current;
          return stable;
        },
        { intervals: [100, 200, 400, 800, 1_000] },
      )
      .toBeGreaterThanOrEqual(2);
    return workerCount();
  };
  let workersCreated = 0;
  let workersClosed = 0;
  let peakWorkers = 0;
  // The runtime asks the page-side machine controller to create every process
  // worker, so these are top-level dedicated workers rather than workers nested
  // beyond Playwright's page.workers() visibility.
  page.on("worker", (worker) => {
    workersCreated++;
    peakWorkers = Math.max(peakWorkers, workerCount());
    worker.on("close", () => workersClosed++);
  });

  await page.goto("/");
  await expect
    .poll(() => page.evaluate(() => typeof window.startRemoteMemoryLifecycle))
    .toBe("function");
  const pageBaseline = workerCount();
  await memorySample("before");

  try {
    await page.evaluate(() => window.startRemoteMemoryLifecycle());
    // Linux may retain a workqueue worker that it creates lazily under load.
    // Take the baseline only after exercising the measured workload so that
    // legitimate workqueue growth is not reported as a process-worker leak.
    for (let batch = 0; batch < 4; batch++) {
      const warmup = await page.evaluate(
        ({ batch }) => window.runRemoteMemoryLifecycleBatch(`warmup-${batch}`, 8),
        { batch },
      );
      expect(warmup.stderr).toBe("");
      expect(warmup.status).toEqual({ code: 0, signal: null, success: true });
      await settledWorkerCount();
    }
    const machineBaseline = await settledWorkerCount();
    expect(machineBaseline).toBeGreaterThan(pageBaseline);
    // A kernel thread Linux starts later, under load, holds a worker of its
    // own, so count the workers beside the kernel's threads. Counting them
    // runs processes, whose workers the poll waits out.
    const workersBesideKernelThreads = async () => {
      const threads = await page.evaluate(() => window.countRemoteMemoryLifecycleKernelThreads());
      await settledWorkerCount();
      return workerCount() - threads;
    };
    const baseline = await workersBesideKernelThreads();
    // Workers whose threads ended wait in a pool of three (one CPU plus two),
    // which they may grow to twice that. How many wait depends on timing, so
    // up to three more is no leak, but one for each of a batch's processes is.
    const poolGrowth = 3;

    for (let batch = 0; batch < 3; batch++) {
      const result = await page.evaluate(
        ({ batch }) => window.runRemoteMemoryLifecycleBatch(batch, 8),
        { batch },
      );
      expect(result.stderr).toBe("");
      expect(result.status).toEqual({ code: 0, signal: null, success: true });
      expect(result.stdout).toBe(`batch=${batch} processes=8\n`);
      // Fewer is no leak: a process alive at the baseline may end meanwhile.
      await expect
        .poll(workersBesideKernelThreads, { timeout: 15_000 })
        .toBeLessThanOrEqual(baseline + poolGrowth);
      await memorySample(`batch-${batch}`);
    }
    expect(peakWorkers).toBeGreaterThan(machineBaseline);
  } finally {
    await page.evaluate(() => window.closeRemoteMemoryLifecycle());
  }

  await expect.poll(workerCount).toBe(pageBaseline);
  await expect.poll(() => workersClosed).toBe(workersCreated);
  await memorySample("after-close");
});

test("reads a process blocked outside the kernel, and reciprocally", async ({ page }) => {
  page.on("console", (message) => console.log(`[browser] ${message.text()}`));
  page.on("pageerror", (error) => console.error(`[browser] ${error.stack ?? error}`));

  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof window.remoteMemoryProtocol)).toBe("function");
  await page.evaluate(() => window.remoteMemoryProtocol());
});

test("reads and writes a process that makes no system calls", async ({ page }) => {
  page.on("console", (message) => console.log(`[browser] ${message.text()}`));
  page.on("pageerror", (error) => console.error(`[browser] ${error.stack ?? error}`));

  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof window.remoteMemoryBusy)).toBe("function");
  await page.evaluate(() => window.remoteMemoryBusy());
});
