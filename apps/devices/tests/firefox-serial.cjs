// Real WebSerial in Firefox, with its own mock (loopback) port.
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
  console.log(
    await page.evaluate(() => ({
      props: Object.getOwnPropertyNames(Serial.prototype),
      auto: navigator.serial.autoselectPorts,
    })),
  );
  await page.evaluate(() => {
    navigator.serial.autoselectPorts = true;
  });
  await page.click("[data-kind=serial] [data-connect=real]");
  await page.waitForTimeout(2500);
  console.log("status:", await page.textContent("[data-kind=serial] .status"));
  const sh = (script) =>
    page
      .evaluate(async (s) => {
        const r = await Promise.race([
          guest.run(["sh", "-c", s]),
          new Promise((_, n) => setTimeout(() => n(new Error("timed out")), 15000)),
        ]);
        const d = new TextDecoder();
        return `[${r.status.code}] ` + d.decode(r.stdout) + d.decode(r.stderr);
      }, script)
      .catch((e) => "FAIL " + e.message);
  console.log(await sh("lsusb | grep -v vhci; ls -l /dev/ttyACM0"));
  console.log(
    await sh(
      "exec 3<>/dev/ttyACM0; stty -F /dev/ttyACM0 115200 raw -echo; echo hello from the guest >&3; timeout 1 cat <&3",
    ),
  );
  console.log(
    await sh(
      "exec 3<>/dev/ttyACM0; stty -F /dev/ttyACM0 9600 parenb raw -echo; echo other speed >&3; timeout 1 cat <&3",
    ),
  );
  console.log(
    await sh(
      "stty -F /dev/ttyACM0 raw -echo 921600; exec 3<>/dev/ttyACM0; dd if=/dev/urandom of=/tmp/a bs=1024 count=256 2>/dev/null; (cat /tmp/a >&3) & time head -c 262144 <&3 >/tmp/b; cmp /tmp/a /tmp/b && echo same",
    ),
  );
  await page.click("[data-kind=serial] button:has-text('Unplug')");
  await page.waitForTimeout(1000);
  console.log(
    "status:",
    await page.textContent("[data-kind=serial] .status"),
    await sh("ls /dev/ttyACM0"),
  );
  await page.click("[data-kind=serial] [data-connect=real]");
  await page.waitForTimeout(2500);
  console.log(
    "again:",
    await sh(
      "exec 3<>/dev/ttyACM0; stty -F /dev/ttyACM0 115200 raw -echo; echo again >&3; timeout 1 cat <&3",
    ),
  );
  await browser.close();
})().catch((e) => {
  console.log("FAIL", e.message);
  process.exit(1);
});
