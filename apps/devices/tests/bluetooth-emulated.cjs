// The page's "Choose a device" path through Chromium's own navigator.bluetooth, with a CDP-emulated peripheral.
const { launch } = require("./page.cjs");
(async () => {
  const { browser, page, text, sh } = await launch(process.argv[2], {
    args: ["--enable-features=WebBluetooth", "--enable-experimental-web-platform-features"],
  });
  console.log("navigator.bluetooth", await page.evaluate(() => String(navigator.bluetooth)));
  const bt = await browser.newBrowserCDPSession(),
    pg = await page.context().newCDPSession(page);
  const s = async (m, p) => {
    try {
      return await (m.startsWith("Blue") ? bt : pg).send(m, p);
    } catch (e) {
      console.log("CDP", m, e.message);
      throw e;
    }
  };
  const address = "09:09:09:09:09:09",
    W = "BluetoothEmulation.";
  await s(W + "enable", { state: "powered-on", leSupported: true });
  await s(W + "simulatePreconnectedPeripheral", {
    address,
    name: "Emulated battery",
    manufacturerData: [],
    knownServiceUuids: ["0000180f-0000-1000-8000-00805f9b34fb"],
  });
  const chars = {};
  let value = Buffer.from([42]);
  bt.on(W + "gattOperationReceived", async (e) => {
    console.log("gatt", e.type);
    if (e.type === "discovery") {
      const { serviceId } = await s(W + "addService", {
        address,
        serviceUuid: "0000180f-0000-1000-8000-00805f9b34fb",
      }).catch(() => ({}));
      if (serviceId) {
        const { characteristicId } = await s(W + "addCharacteristic", {
          serviceId,
          characteristicUuid: "00002a19-0000-1000-8000-00805f9b34fb",
          properties: { read: true, write: true, notify: true },
        });
        chars.id = characteristicId;
        await s(W + "addDescriptor", {
          characteristicId,
          descriptorUuid: "00002902-0000-1000-8000-00805f9b34fb",
        });
      }
    }
    await s(W + "simulateGATTOperationResponse", { address, type: e.type, code: 0 }).catch(
      () => {},
    );
  });
  bt.on(W + "characteristicOperationReceived", async (e) => {
    console.log("char", e.type, e.data ?? "", e.writeType ?? "");
    if (e.type === "write") value = Buffer.from(e.data, "base64");
    await s(W + "simulateCharacteristicOperationResponse", {
      characteristicId: e.characteristicId,
      type: e.type,
      code: 0,
      ...(e.type === "read" ? { data: value.toString("base64") } : {}),
    }).catch(() => {});
  });
  let last, timer;
  pg.on("DeviceAccess.deviceRequestPrompted", (e) => {
    last = e;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      console.log("prompt", JSON.stringify(last.devices));
      await s("DeviceAccess.selectPrompt", { id: last.id, deviceId: last.devices[0].id }).catch(
        () => {},
      );
    }, 700);
  });
  await s("DeviceAccess.enable");
  await page.click("[data-kind=bluetooth] [data-connect=real]");
  await page.waitForTimeout(2500);
  const status = await page.textContent("[data-kind=bluetooth] .status");
  console.log("status:", status);
  const guest_address = status.match(/[0-9A-F:]{17}/)?.[0];
  if (guest_address)
    console.log(
      await sh(
        `(sleep 2; for c in 'read-value 0x0003' 'register-notify 0x0003' 'write-value 0x0003 7 8' 'read-value 0x0003'; do echo "$c"; sleep .4; done) | timeout 15 btgatt-client -d ${guest_address} -t random 2>&1`,
      ),
    );
  await browser.close();
})().catch((e) => {
  console.log("FAIL", e);
  process.exit(1);
});
