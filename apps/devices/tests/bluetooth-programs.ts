// btgatt-client on a fake device: reads, writes, notifications, errors, link loss, reconnect.
import { boot } from "./boot.ts";
import { bluetoothAdapter } from "../../../packages/lowland/src/machine/index.ts";
import { FakeBluetoothDevice } from "../../../packages/lowland/test/fake-bluetooth.ts";
const adapter = bluetoothAdapter();
const { agent, machine, sh } = await boot([adapter]);
const device = new FakeBluetoothDevice();
const { address } = adapter.add(device);
const strip = (s: string) => s.replace(/\x1b\[[\d;]*m/g, "").replaceAll("[GATT client]# ", "");
const step = async (n: string, s: string, t = 30000) => {
  console.log("---", n);
  console.log(strip(await sh(s, t).catch((e) => "FAIL " + e.message)));
  console.log("device:", device.log.splice(0).join(", "));
};
const gatt = (lines: string[], opts = "") =>
  `(sleep 1.2; ${lines.map((l) => (l.startsWith("sleep") ? l : `echo '${l}'; sleep 0.25`)).join("; ")}) | timeout 12 btgatt-client ${opts} -d ${address} -t random 2>&1 | grep -v -i 'service\\|charac\\|descr\\|^$'`;
await step("up", "sleep 0.3; hciconfig hci0 up; hciconfig hci0 name");
await step(
  "reads",
  gatt([
    "read-value 0x0006",
    "read-value 0x0009",
    "read-value 0x000c",
    "read-value 0x000e",
    "read-value 0x0013",
    "read-value 0x0003",
    "read-value 0x0063",
  ]),
);
await step(
  "notify",
  gatt(["register-notify 0x0003", "sleep 1.2", "unregister-notify 1", "sleep 0.5"]),
);
await step(
  "echo",
  gatt([
    "register-notify 0x0011",
    "write-value 0x0011 1 2 3",
    "write-value -w 0x0011 4 5",
    "read-value 0x0011",
  ]),
);
const long = Array.from({ length: 60 }, (_, i) => i).join(" ");
await step("long write", gatt([`write-long-value 0x0011 0 ${long}`, "read-long-value 0x0011 0"]));
await step("big mtu", gatt([`write-value 0x0011 ${long}`, "read-value 0x0011"], "-m 517"));
await step("link lost", gatt(["write-value -w 0x0015 0", "sleep 1", "read-value 0x0009"]));
await step("reconnect", gatt(["read-value 0x0009"]));
await step("pairing asked", gatt(["read-value 0x0009"], "-s medium"));
await step(
  "reset",
  "hciconfig hci0 reset; hciconfig hci0 | grep UP; hciconfig hci0 down; hciconfig hci0 up; hciconfig hci0 | grep UP",
);
await step("again", gatt(["read-value 0x0009"]));
console.log(await sh("dmesg | grep -i 'bluetooth: hci'"));
machine.close();
await machine.closed;
