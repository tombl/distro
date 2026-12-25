// lsusb, a libusb program and dfu-util on a fake USB device, then its speed.
import { boot } from "./boot.ts";
import { FakeUsbDevice } from "../../../packages/lowland/test/fake-usb.ts";
const { agent, machine, sh } = await boot();
const device = new FakeUsbDevice();
const t0 = performance.now();
const att = await agent.attachUsb(device);
console.log("attached in", performance.now() - t0);
console.log(
  await sh(
    "i=0; until [ -e /sys/bus/usb/devices/1-1/1-1:1.1 ] || [ $i = 50 ]; do sleep 0.1; i=$((i+1)); done; lsusb; lsusb -t; lsusb -v -d 1209:df11 2>&1",
  ),
);
console.log(device.calls);
console.log(await sh("usb-test loopback"));
const child = await agent.exec(["usb-test", "timeout"]);
let text = "";
const d = new TextDecoder();
for await (const c of child.stdout) {
  const s = d.decode(c);
  text += s;
  if (s.includes("timed out")) {
    device.inject(new TextEncoder().encode("first"));
    device.inject(new TextEncoder().encode("second"));
  }
}
console.log("timeout:", JSON.stringify(text), await child.status);
console.log(
  await sh(
    "dd if=/dev/urandom of=/tmp/fw bs=1000 count=77 2>/dev/null; dfu-util -l; dfu-util -D /tmp/fw; dfu-util -U /tmp/back; ls -l /tmp/fw /tmp/back; sha256sum /tmp/fw /tmp/back",
  ),
);
const { createHash } = await import("node:crypto");
console.log(
  "host sha",
  createHash("sha256").update(device.firmware).digest("hex"),
  device.firmware.length,
);
console.log(await sh("usb-test bench", 60000));
await att.detach();
console.log(await sh("sleep 0.5; lsusb; dmesg | grep -iE 'usb|vhci' | tail -20"));
machine.close();
await machine.closed;
