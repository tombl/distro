import assert from "node:assert/strict";
import { FakeBluetoothDevice } from "../../test/fake-bluetooth.ts";
import { guest_test } from "../../test/guest.ts";
import { bluetoothAdapter } from "../machine/index.ts";

guest_test("Bluetooth LE devices", async (t, fixture) => {
  const adapter = bluetoothAdapter();
  const guest = await fixture.spawn([adapter]);
  const device = new FakeBluetoothDevice();
  const { address, remove } = adapter.add(device);
  assert.equal((await guest.run(["hciconfig", "hci0", "up"])).status.code, 0);

  /** Types `commands` into BlueZ's GATT client, each once the last has answered. */
  async function gatt(...commands: [command: string, answer: RegExp][]) {
    const child = await guest.exec(["btgatt-client", "-d", address, "-t", "random"], {
      signal: AbortSignal.timeout(20_000),
    });
    const input = child.stdin.getWriter();
    const steps: [string | undefined, RegExp][] = [
      [undefined, /discovery procedures complete/],
      ...commands,
    ];
    let output = "";
    let unseen = "";
    const decoder = new TextDecoder();
    for await (const chunk of child.stdout) {
      const text = decoder.decode(chunk);
      output += text;
      unseen += text;
      while (steps[0] && steps[0][1].test(unseen)) {
        steps.shift();
        unseen = "";
        if (steps[0]) await input.write(new TextEncoder().encode(`${steps[0][0]}\n`));
        else await input.close();
      }
    }
    assert.equal(steps.length, 0, `no ${steps[0]?.[1]} in ${output}`);
  }

  // The fake numbers its attributes in order, from the heart rate service.
  const HEART_RATE = "0x0003";
  const BATTERY = "0x0009";
  const SERIAL_NUMBER = "0x000e";
  const ECHO = "0x0011";
  const DROP_LINK = "0x0015";

  await t.test("reads, and passes on the browser's refusals", async () => {
    await gatt(
      [`read-value ${BATTERY}`, /1 bytes\): 57/],
      [`read-value ${SERIAL_NUMBER}`, /Read Not Permitted/],
    );
  });

  await t.test("writes values longer than a packet", async () => {
    const value = Array.from({ length: 100 }, (_, index) => index);
    await gatt(
      [`write-long-value ${ECHO} 0 ${value.join(" ")}`, /Write successful/],
      [`read-long-value ${ECHO} 0`, /100 bytes\): 00 01 [^]* 62 63/],
    );
    assert.ok(device.log.includes("write 6e400002 100"), device.log.join(", "));
  });

  await t.test("a read of a subscribed value is not a notification too", async () => {
    await gatt(
      [`register-notify ${ECHO}`, /Registered/],
      [`write-value ${ECHO} 7`, /Not\/Ind: 0x0011 - \(1 bytes\): 07[^]*successful/],
      // Anything but the answer to the read, such as another 07, fails the match.
      [`read-value ${ECHO}`, /^(?![^]*Not\/Ind)[^]*Read value \(1 bytes\): 07/],
    );
  });

  await t.test("notifies, and survives the loss of the link", async () => {
    await gatt(
      [`register-notify ${HEART_RATE}`, /(Not\/Ind: 0x0003[^]*){3}/],
      [`write-value -w ${DROP_LINK} 0`, /disconnected/],
    );
    await gatt([`read-value ${BATTERY}`, /1 bytes\): 57/]);
  });

  await t.test("a removed device is disconnected", () => {
    remove();
    assert.equal(device.gatt.connected, false);
  });
});
