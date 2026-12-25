// Speed in Chromium. The page has to serve the guest that rootfs.nix builds.
const { launch } = require("./page.cjs");
(async () => {
  const { browser, page, sh } = await launch(process.argv[2]);
  await page.evaluate(async () => {
    const { FakeSerialPort, FakeUsbDevice, FakeBluetoothDevice } = await import("./fakes.js");
    await guest.attachUsb(new FakeUsbDevice());
    let n = 0;
    globalThis.count = () => n;
    await guest.attachUsb(
      serialUsbDevice(
        new FakeSerialPort((d, p) => {
          n += d.length;
          if (d.length < 16 && new TextDecoder().decode(d).includes("flood")) {
            const c = new Uint8Array(65536).fill(0x55);
            for (let i = 0; i < 256; i++) p.send(c);
          }
        }),
      ),
    );
    adapter.add(new FakeBluetoothDevice());
  });
  await page.waitForTimeout(1500);
  console.log(await sh("usb-test bench"));
  console.log(
    await sh(
      "stty -F /dev/ttyACM0 115200 raw -echo; exec 3<>/dev/ttyACM0; echo flood >&3; time head -c 16777216 <&3 | md5sum",
    ),
  );
  const ms = 'ms() { cut -d" " -f1 /proc/uptime | tr -d .; }; ';
  console.log(
    "serial out, 10 ms units:",
    await sh(
      ms +
        "stty -F /dev/ttyACM0 raw -echo; a=$(ms); dd if=/dev/zero of=/dev/ttyACM0 bs=64k count=256 2>/dev/null; stty -F /dev/ttyACM0 9600; b=$(ms); echo $((b-a))",
    ),
    await page.evaluate(() => count()),
  );
  console.log(await sh("att-bench DF:AC:4B:04:03:6D"));
  await browser.close();
})().catch((e) => {
  console.log("FAIL", e.message);
  process.exit(1);
});
