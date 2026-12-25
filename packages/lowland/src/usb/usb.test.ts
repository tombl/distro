import assert from "node:assert/strict";
import { FakeSerialPort } from "../../test/fake-serial.ts";
import { FakeUsbDevice } from "../../test/fake-usb.ts";
import { guest_test, type TestGuest } from "../../test/guest.ts";
import { connect_with_retry } from "../../test/helpers.ts";
import { serialUsbDevice } from "../guest/index.ts";

async function sh(guest: TestGuest, script: string) {
  const { status, stdout, stderr } = await guest.run(["sh", "-c", script], {
    signal: AbortSignal.timeout(20_000),
  });
  const decoder = new TextDecoder();
  assert.equal(status.code, 0, decoder.decode(stderr));
  return decoder.decode(stdout);
}

guest_test("USB devices", async (t, fixture) => {
  const guest = await fixture.spawn();
  const device = new FakeUsbDevice();
  const attachment = await guest.attachUsb(device);
  const last_interface = "/sys/bus/usb/devices/1-1:1.1";
  await connect_with_retry(() => guest.fs.stat(last_interface));

  await t.test("transfers of every size arrive whole", async () => {
    assert.equal(await sh(guest, "usb-test loopback"), "loopback ok\n");
  });

  await t.test("a read that timed out in the guest loses no data", async () => {
    const child = await guest.exec(["usb-test", "timeout"]);
    const decoder = new TextDecoder();
    let output = "";
    for await (const chunk of child.stdout) {
      const text = decoder.decode(chunk);
      output += text;
      if (!text.includes("timed out")) continue;
      device.inject(new TextEncoder().encode("first"));
      device.inject(new TextEncoder().encode("second"));
    }
    assert.equal((await child.status).code, 0);
    assert.match(output, /first[^]*second/);
  });

  await t.test("dfu-util writes firmware and reads it back", async () => {
    const firmware = crypto.getRandomValues(new Uint8Array(5000));
    await guest.fs.writeFile("/tmp/firmware", firmware);
    await sh(guest, "dfu-util -D /tmp/firmware && dfu-util -U /tmp/back");
    assert.deepEqual(device.firmware, firmware);
    assert.deepEqual(new Uint8Array(await guest.fs.readFile("/tmp/back")), firmware);
  });

  await t.test("detaching unplugs and closes the device", async () => {
    await attachment.detach();
    assert.equal(device.opened, false);
    await sh(guest, `while [ -e ${last_interface} ]; do sleep 0.1; done`);
  });
});

guest_test("serial ports", async (t, fixture) => {
  const guest = await fixture.spawn();
  const port = new FakeSerialPort((data, port) => port.send(data));
  const attachment = await guest.attachUsb(serialUsbDevice(port));
  await connect_with_retry(() => guest.fs.stat("/dev/ttyACM0"));

  await t.test("the guest's settings reach the port before its data", async () => {
    // The fake returns garbage at any speed but 115200.
    const output = await sh(
      guest,
      `exec 3<>/dev/ttyACM0
      stty -F /dev/ttyACM0 115200 parenb cs7 cstopb raw -echo
      echo hello >&3
      head -n 1 <&3`,
    );
    assert.equal(output, "hello\n");
    assert.ok(port.log.includes("open 115200 7E2"), port.log.join(", "));
    assert.ok(port.log.includes("DTR- RTS-"), port.log.join(", "));
  });

  await t.test("a line error does not end the stream", async () => {
    const reading = sh(guest, "stty -F /dev/ttyACM0 115200 raw -echo; head -n 1 </dev/ttyACM0");
    await new Promise((resolve) => setTimeout(resolve, 500));
    port.fail("FramingError");
    await new Promise((resolve) => setTimeout(resolve, 100));
    port.send("after\n");
    assert.match(await reading, /after\n$/);
  });

  await t.test("detaching closes the port", async () => {
    await attachment.detach();
    assert.equal(port.log.at(-1), "close");
    assert.equal(port.readable, null);
  });
});
