// Drives the page in Chromium with a fake serial port and a fake USB device.
const { chromium } = require("../../../packages/browser-tests/node_modules/@playwright/test");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
exports.shot = (name) => join(process.env.SHOTS ?? tmpdir(), name);
exports.launch = async (url, options = {}) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM, ...options });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 2,
  });
  page.on("console", (m) => console.log("[page]", m.text()));
  page.on("pageerror", (e) => console.log("[pageerror]", e.stack));
  await page.goto(url);
  await page.waitForFunction(
    () => /running|rror/.test(document.querySelector("#machine").textContent),
    null,
    { timeout: 60000 },
  );
  console.log(await page.textContent("#machine"));
  const text = () =>
    page.evaluate(() => {
      const b = term.buffer.active;
      let s = "";
      for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + "\n";
      return s.trimEnd();
    });
  const sh = (script) =>
    page.evaluate(async (s) => {
      const r = await guest.run(["sh", "-c", s]);
      const d = new TextDecoder();
      return `[${r.status.code}] ` + d.decode(r.stdout) + d.decode(r.stderr);
    }, script);
  return { browser, page, text, sh };
};
if (require.main === module)
  (async () => {
    const { browser, page, text, sh } = await exports.launch(process.argv[2]);
    console.log(
      "apis",
      await page.evaluate(() => ({
        serial: !!navigator.serial,
        usb: !!navigator.usb,
        bluetooth: !!navigator.bluetooth,
        coi: crossOriginIsolated,
      })),
    );
    await page.click("[data-kind=serial] [data-connect=fake]");
    await page.waitForSelector("[data-kind=serial] .try");
    await page.waitForTimeout(1500);
    await page.click("[data-kind=serial] .try >> nth=0");
    await page.waitForTimeout(1500);
    await page.keyboard.type("temp\n", { delay: 50 });
    await page.keyboard.type("led on\n", { delay: 50 });
    await page.waitForTimeout(800);
    await page.screenshot({ path: exports.shot("serial-fake.png") });
    await page.keyboard.press("Control+X");
    await page.waitForTimeout(800);
    await page.click("[data-kind=usb] [data-connect=fake]");
    await page.waitForSelector("[data-kind=usb] .try");
    await page.waitForTimeout(1500);
    await page.evaluate(() => term.clear());
    for (const i of [0, 2]) {
      await page.click(`[data-kind=usb] .try >> nth=${i}`);
      await page.waitForTimeout(1500);
    }
    await page.screenshot({ path: exports.shot("usb-fake.png") });
    console.log(await text());
    console.log(
      await sh(
        "dd if=/dev/urandom of=/tmp/fw bs=1000 count=77 2>/dev/null; dfu-util -D /tmp/fw >/dev/null 2>&1; dfu-util -U /tmp/back >/dev/null 2>&1; sha256sum /tmp/fw /tmp/back",
      ),
    );
    await page.click("[data-kind=usb] button:has-text('Unplug')");
    await page.waitForTimeout(1000);
    console.log(await sh("lsusb"));
    await browser.close();
  })();
