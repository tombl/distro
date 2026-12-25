import assert from "node:assert/strict";
import { FakeUsbDevice } from "../../test/fake-usb.ts";
import { guest_test, type TestGuest } from "../../test/guest.ts";
import { connect_with_retry } from "../../test/helpers.ts";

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
