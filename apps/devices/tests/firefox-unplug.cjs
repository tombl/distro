// The mock port is pulled out while a guest program reads it.
const { firefox } = require("../../../packages/browser-tests/node_modules/@playwright/test");
(async () => {
  const browser = await firefox.launch({
    firefoxUserPrefs: {
      "dom.webserial.enabled": true,
      "dom.webserial.gated": false,
      "dom.webserial.testing.enabled": true,
    },
  });
  const page = await browser.newPage();
  page.on("pageerror", (e) => console.log("[pageerror]", e.stack || e));
  page.on("console", (m) => console.log("[page]", m.text().slice(0, 300)));
  await page.goto(process.argv[2]);
  await page.waitForFunction(
    () => /running|rror/.test(document.querySelector("#machine").textContent),
    null,
    { timeout: 45000 },
  );
  await page.evaluate(async () => {
    navigator.serial.autoselectPorts = true;
    await navigator.serial.removeAllMockDevices();
    await navigator.serial.simulateDeviceConnection("mine", "/dev/ttyMINE", 0x1a86, 0x7523);
  });
  await page.click("[data-kind=serial] [data-connect=real]");
  await page.waitForTimeout(2000);
  console.log(
    await page.evaluate(async () => {
      const d = new TextDecoder();
      const r = await guest.run(["sh", "-c", "lsusb | grep 1a86"]);
      return d.decode(r.stdout);
    }),
  );
  const reading = page.evaluate(async () => {
    const r = await guest.run([
      "sh",
      "-c",
      "stty -F /dev/ttyACM0 raw; cat /dev/ttyACM0; echo cat ended $?",
    ]);
    const d = new TextDecoder();
    return d.decode(r.stdout) + d.decode(r.stderr);
  });
  await page.waitForTimeout(1000);
  await page.evaluate(() => navigator.serial.simulateDeviceDisconnection("mine"));
  console.log(
    await Promise.race([reading, new Promise((r) => setTimeout(() => r("cat still hangs"), 8000))]),
  );
  console.log("status:", await page.textContent("[data-kind=serial] .status"));
  await browser.close();
})().catch((e) => {
  console.log("FAIL", e.message);
  process.exit(1);
});
