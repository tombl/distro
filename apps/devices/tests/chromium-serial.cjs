// Real WebSerial in headed Chromium on this machine's ttyS0, chosen in the real chooser.
// The clicks fit a page at http://localhost: a longer address moves the chooser's buttons.
const { launch } = require("./page.cjs");
const { execSync } = require("node:child_process");
// The port keeps its last settings, so start from others than the guest will set.
execSync("sudo -n stty -F /dev/ttyS0 9600 -parenb cs8 -cstopb");
const x = (c) => execSync("xdotool " + c);
(async () => {
  const { browser, page, sh } = await launch(process.argv[2], {
    headless: false,
    args: ["--window-size=1280,800", "--window-position=0,0"],
  });
  await page.click(`[data-kind=serial] [data-connect=real]`);
  await page.waitForTimeout(2000);
  x("mousemove 170 175 click 1");
  await page.waitForTimeout(500);
  x("mousemove 503 511 click 1");
  await page.waitForTimeout(2500);
  console.log("status:", await page.textContent("[data-kind=serial] .status"));
  const stty = () =>
    execSync(
      "sudo -n stty -F /dev/ttyS0 | head -1; sudo -n stty -F /dev/ttyS0 -a | grep -o -E '.?parenb|cs[78]|.?cstopb' | tr '\\n' ' '",
    )
      .toString()
      .trim();
  console.log("lsusb:", await sh("lsusb | grep -v vhci"));
  page.evaluate(() => {
    guest
      .run([
        "sh",
        "-c",
        "exec 3<>/dev/ttyACM0; stty -F /dev/ttyACM0 19200 parenb cs7 cstopb raw -echo; echo lowland >&3; echo wrote $?; sleep 4",
      ])
      .then((r) => console.log("guest:", new TextDecoder().decode(r.stdout), r.status.code));
  });
  await page.waitForTimeout(2500);
  console.log("host tty while the guest has it at 19200 7E2:", stty());
  await page.waitForTimeout(3000);
  await page.click("[data-kind=serial] button:has-text('Unplug')");
  await page.waitForTimeout(800);
  console.log("status:", await page.textContent("[data-kind=serial] .status"));
  await browser.close();
})().catch((e) => {
  console.log("FAIL", e.message);
  process.exit(1);
});
