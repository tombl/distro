// Checks in a browser that GL programs draw, and cannot reach each other:
//   node check.mjs chromium|firefox LOWLAND_PACKAGE ROOTFS
// PLAYWRIGHT names the Playwright module, when it is not installed here.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

const [name, lowland, rootfs] = process.argv.slice(2);
const playwright = await import(process.env.PLAYWRIGHT ?? "@playwright/test");
const software = {
  chromium: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"], channel: "chromium" },
  firefox: { firefoxUserPrefs: { "webgl.force-enabled": true, "webgl.forbid-software": false } },
};
const port = 8099;
const server = spawn(
  process.execPath,
  [fileURLToPath(new URL("serve.mjs", import.meta.url)), lowland, rootfs],
  { env: { ...process.env, PORT: port }, stdio: ["ignore", "pipe", "inherit"] },
);
await once(server.stdout, "data");
const browser = await playwright[name].launch(software[name]);
try {
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.error(error));
  await page.goto(`http://localhost:${port}/?bare`);
  await page.waitForFunction(() => globalThis.ready);
  // `leak` looks for another program's data in what the host kept, `isolation`
  // forges buffers and sends broken batches, and the others draw.
  for (const program of ["leak", "isolation", "contexts", "share"]) {
    const { status, output } = await page.evaluate((program) => run(program), program);
    console.log(`${status.success ? "ok" : "FAILED"} ${program}: ${output.trim()}`);
    if (!status.success) process.exitCode = 1;
  }
  // Without a context nothing is drawn, and so nothing leaks either.
  const lost = await page.evaluate(() =>
    document.querySelector("#screen").getContext("webgl2").isContextLost(),
  );
  if (lost) throw new Error("the browser lost the WebGL context");
} finally {
  await browser.close();
  server.kill();
}
