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
const port = process.env.PORT ?? 8099;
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
  // forges buffers and sends broken batches, and the others check what they draw.
  for (const program of ["leak", "isolation", "contexts", "share", "skip", "upload"]) {
    const { status, output } = await page.evaluate((program) => run(program), program);
    console.log(`${status.success ? "ok" : "FAILED"} ${program}: ${output.trim()}`);
    if (!status.success) process.exitCode = 1;
  }
  // Takes the WebGL context away while a program draws.
  for (const [args, expected] of [[[], "new context: draws"], [["ignore"], "cannot recover"]]) {
    const { status, output } = await page.evaluate(async (args) => {
      const program = run("reset", "", args);
      const frames = lg.frames;
      while (lg.frames < frames + 5) await new Promise((resolve) => setTimeout(resolve, 10));
      await loseContext();
      return program;
    }, args);
    const good = output.includes(expected) && status.success === !args.length;
    console.log(`${good ? "ok" : "FAILED"} reset ${args}: ${output.trim()}`);
    if (!good) process.exitCode = 1;
  }
  // The host still has what the guest's CPU drew, so that comes back by itself.
  const pixels = await page.evaluate(async () => {
    const gl = document.querySelector("#screen").getContext("webgl2");
    const read = () => {
      const pixel = new Uint8Array(4);
      gl.readPixels(100, 100, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      return [...pixel.subarray(0, 3)].join();
    };
    const settled = () => new Promise((resolve) => setTimeout(resolve, 1000));
    await sh("tr '\\0' '\\100' </dev/zero | head -c 3686400 >/dev/fb0");
    await settled();
    const before = read();
    await loseContext();
    await settled();
    return { before, after: read() };
  });
  const same = pixels.before === "64,64,64" && pixels.after === pixels.before;
  console.log(`${same ? "ok" : "FAILED"} picture: ${JSON.stringify(pixels)}`);
  if (!same) process.exitCode = 1;
  // The same for what a GL program drew, before any program draws again.
  const still = await page.evaluate(async () => {
    const context = document.querySelector("#screen").getContext("webgl2");
    const read = () => {
      const pixels = new Uint8Array(lg.canvas.width * lg.canvas.height * 4);
      context.readPixels(0, 0, lg.canvas.width, lg.canvas.height, context.RGBA, context.UNSIGNED_BYTE, pixels);
      return pixels;
    };
    const frames = lg.frames;
    void run("es2gears");
    while (lg.frames < frames + 5) await new Promise((resolve) => setTimeout(resolve, 10));
    await sh("kill -STOP $(pidof es2gears)");
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const before = read();
    await loseContext();
    await new Promise((resolve) => setTimeout(resolve, 500));
    const after = read();
    await sh("kill -KILL $(pidof es2gears)");
    const count = (test) => before.filter(test).length;
    return {
      drawn: count((value, i) => value !== before[i % 4]),
      wrong: count((value, i) => value !== after[i]),
    };
  });
  console.log(`${still.drawn && !still.wrong ? "ok" : "FAILED"} still picture: ${JSON.stringify(still)}`);
  if (!still.drawn || still.wrong) process.exitCode = 1;
  // Without a context nothing is drawn, and so nothing leaks either.
  const lost = await page.evaluate(() =>
    document.querySelector("#screen").getContext("webgl2").isContextLost(),
  );
  if (lost) throw new Error("the browser lost the WebGL context");
} finally {
  await browser.close();
  server.kill();
}
