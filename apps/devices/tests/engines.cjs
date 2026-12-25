// All three fakes in one engine: node engines.cjs <chromium|firefox|webkit> <url>
const pw = require("../../../packages/browser-tests/node_modules/@playwright/test");
(async () => {
  const [name, url] = process.argv.slice(2);
  const browser = await pw[name].launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on("pageerror", (e) => console.log("[pageerror]", e.stack || e));
  page.on("console", (m) => m.type() !== "log" && console.log("[page]", m.text()));
  await page.goto(url);
  await page.waitForFunction(
    () => /running|rror/.test(document.querySelector("#machine").textContent),
    null,
    { timeout: 45000 },
  );
  console.log(name, browser.version(), await page.textContent("#machine"));
  console.log(
    "apis",
    await page.evaluate(() => ({
      serial: !!navigator.serial,
      usb: !!navigator.usb,
      bluetooth: !!navigator.bluetooth,
    })),
  );
  const sh = (script) =>
    page.evaluate(async (s) => {
      const r = await guest.run(["sh", "-c", s]);
      const d = new TextDecoder();
      return `[${r.status.code}] ` + d.decode(r.stdout) + d.decode(r.stderr);
    }, script);
  for (const k of ["serial", "usb", "bluetooth"]) {
    await page.click(`[data-kind=${k}] [data-connect=fake]`);
    await page.waitForSelector(`[data-kind=${k}] .try`);
    console.log(k, await page.textContent(`[data-kind=${k}] .status`));
  }
  await page.waitForTimeout(1500);
  console.log(
    await sh(
      "lsusb; exec 3<>/dev/ttyACM0; stty -F /dev/ttyACM0 115200 raw -echo; echo temp >&3; timeout 1 cat <&3",
    ),
  );
  console.log(
    await sh(
      "dd if=/dev/urandom of=/tmp/fw bs=1000 count=20 2>/dev/null; dfu-util -D /tmp/fw >/dev/null 2>&1; dfu-util -U /tmp/back >/dev/null 2>&1; cmp /tmp/fw /tmp/back && echo dfu same",
    ),
  );
  console.log(
    (
      await sh(
        "(sleep 2; echo 'read-value 0x0009'; sleep 1) | btgatt-client -d DF:AC:4B:04:03:6D -t random 2>&1",
      )
    )
      .split("\n")
      .filter((l) => /Read|Done|rror/.test(l)),
  );
  await browser.close();
})().catch((e) => {
  console.log("FAIL", e.message);
  process.exit(1);
});
