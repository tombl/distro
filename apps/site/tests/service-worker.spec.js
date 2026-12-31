import { expect, test } from "@playwright/test";

test("serves an installed boot tree from OPFS and supports live recovery", async ({ page }) => {
  // Any page of the site but its first, which would boot a system.
  await page.goto("/boot.json");
  test.skip(
    !(await page.evaluate(
      () => "serviceWorker" in navigator && typeof navigator.storage?.getDirectory === "function",
    )),
    "browser does not expose service workers and OPFS",
  );

  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry("boot", { recursive: true }).catch(() => {});
    const registration = await navigator.serviceWorker.register("/service-worker.js", {
      scope: "/",
    });
    await navigator.serviceWorker.ready;
    if (!registration.active) {
      await new Promise((resolve) =>
        registration.installing?.addEventListener("statechange", resolve, { once: true }),
      );
    }

    const boot = await root.getDirectoryHandle("boot", { create: true });
    const assets = await boot.getDirectoryHandle("assets-v1", { create: true });
    const script = await assets.getFileHandle("boot.js", { create: true });
    const scriptWriter = await script.createWritable();
    await scriptWriter.write('document.body.dataset.booted = "local";');
    await scriptWriter.close();
    const index = await boot.getFileHandle("index.html", { create: true });
    const indexWriter = await index.createWritable();
    await indexWriter.write(
      '<!doctype html><body>local boot<script src="/assets-v1/boot.js"></script>',
    );
    await indexWriter.close();
    const mode = await boot.getFileHandle("boot.json", { create: true });
    const modeWriter = await mode.createWritable();
    await modeWriter.write('{ "installed": true }');
    await modeWriter.close();
  });

  await page.goto("/");
  await expect(page.locator("body")).toHaveText("local boot");
  await expect(page.locator("body")).toHaveAttribute("data-booted", "local");
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);

  const bootMode = () => page.evaluate(() => fetch("/boot.json").then((mode) => mode.json()));
  expect(await bootMode()).toEqual({ installed: true });

  const live = await page.goto("/?live=1");
  expect(await live.text()).not.toContain("local boot");
  expect(await bootMode()).toEqual({ installed: false });

  await page.goto("/");
  await expect(page.locator("body")).toHaveText("local boot");
});
