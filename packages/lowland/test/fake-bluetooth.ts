// SPDX-License-Identifier: MIT

import type { GattCharacteristic, GattDescriptor, GattServer } from "../src/bluetooth/att.ts";
import type { BluetoothDeviceLike } from "../src/bluetooth/hci.ts";

type Bytes = Uint8Array<ArrayBuffer>;

const uuid = (short: number) =>
  `${short.toString(16).padStart(8, "0")}-0000-1000-8000-00805f9b34fb`;
const view = (data: Uint8Array) => new DataView(Uint8Array.from(data).buffer);
const text = (value: string) => new TextEncoder().encode(value);

interface Behaviour {
  read?: () => Bytes;
  write?: (value: Bytes) => void;
  notify?: boolean;
  /** Web Bluetooth's blocklist lets a page see this but not read it. */
  blocked?: boolean;
  description?: string;
}

/**
 * A heart rate monitor with an echo service, following Web Bluetooth's rules:
 * one operation at a time, an event for each read as well as each
 * notification, and rejections where a list would be empty.
 */
export class FakeBluetoothDevice extends EventTarget implements BluetoothDeviceLike {
  readonly id = "fake-heart-rate-monitor";
  readonly name = "Fake heart rate";
  /** Every operation that reached the device, in order. */
  readonly log: string[] = [];
  #connected = false;
  #busy = false;
  #services = new Map<string, FakeCharacteristic[]>();
  #beat: ReturnType<typeof setInterval> | undefined;

  readonly gatt: GattServer;

  constructor() {
    super();
    let echo: Bytes = text("hello");
    const add = (service: string, characteristics: [string, Behaviour][]) => {
      this.#services.set(
        service,
        characteristics.map(([id, behaviour]) => new FakeCharacteristic(id, behaviour, this)),
      );
    };
    let rate = 60;
    add(uuid(0x180d), [
      [uuid(0x2a37), { notify: true }],
      [uuid(0x2a38), { read: () => Uint8Array.of(2) }],
    ]);
    add(uuid(0x180f), [[uuid(0x2a19), { read: () => Uint8Array.of(87) }]]);
    add(uuid(0x180a), [
      [uuid(0x2a29), { read: () => text("Lowland") }],
      [uuid(0x2a25), { read: () => text("secret"), blocked: true }],
    ]);
    const echo_characteristic = "6e400002-b5a3-f393-e0a9-e50e24dcca9e";
    add("6e400001-b5a3-f393-e0a9-e50e24dcca9e", [
      [
        echo_characteristic,
        {
          read: () => echo,
          write: (value) => {
            echo = value;
            this.#find(echo_characteristic).change(value);
          },
          notify: true,
          description: "Echo",
        },
      ],
      // An empty write tells the device to drop the link.
      ["6e400003-b5a3-f393-e0a9-e50e24dcca9e", { write: () => this.vanish() }],
    ]);

    const device = this;
    this.gatt = {
      get connected() {
        return device.#connected;
      },
      async connect() {
        device.log.push("connect");
        device.#connected = true;
        clearInterval(device.#beat);
        device.#beat = setInterval(() => {
          device.#find(uuid(0x2a37)).change(Uint8Array.of(0, rate));
          rate = rate === 99 ? 60 : rate + 1;
        }, 250);
        return this;
      },
      disconnect() {
        if (device.#connected) device.vanish();
      },
      async getPrimaryServices() {
        device.#check();
        return Array.from(device.#services, ([service, characteristics]) => ({
          uuid: service,
          getCharacteristics: async () => characteristics,
        }));
      },
    };
  }

  #find(id: string) {
    return [...this.#services.values()].flat().find((other) => other.uuid === id)!;
  }

  #check() {
    if (!this.#connected) throw new DOMException("GATT Server is disconnected.", "NetworkError");
  }

  /** Runs one GATT operation. Browsers reject any that overlaps another. */
  async operate<T>(name: string, work: () => T) {
    this.#check();
    if (this.#busy) throw new DOMException("GATT operation already in progress.", "NetworkError");
    this.#busy = true;
    try {
      await new Promise((resolve) => setTimeout(resolve, 1));
      this.log.push(name);
      return work();
    } finally {
      this.#busy = false;
    }
  }

  /** The link is lost. */
  vanish() {
    this.#connected = false;
    clearInterval(this.#beat);
    for (const characteristic of [...this.#services.values()].flat())
      characteristic.notifying = false;
    this.log.push("disconnect");
    this.dispatchEvent(new Event("gattserverdisconnected"));
  }
}

class FakeCharacteristic extends EventTarget implements GattCharacteristic {
  value: DataView | undefined;
  notifying = false;
  readonly uuid: string;
  readonly properties;
  #behaviour: Behaviour;
  #device: FakeBluetoothDevice;

  constructor(id: string, behaviour: Behaviour, device: FakeBluetoothDevice) {
    super();
    this.uuid = id;
    this.#behaviour = behaviour;
    this.#device = device;
    this.properties = {
      broadcast: false,
      read: behaviour.read !== undefined,
      write: behaviour.write !== undefined,
      writeWithoutResponse: behaviour.write !== undefined,
      notify: behaviour.notify === true,
      indicate: false,
    };
  }

  change(value: Uint8Array) {
    if (this.notifying) this.#set(value);
  }

  #set(value: Uint8Array) {
    this.value = view(value);
    this.dispatchEvent(new Event("characteristicvaluechanged"));
  }

  async getDescriptors(): Promise<GattDescriptor[]> {
    const { description } = this.#behaviour;
    if (!description) throw new DOMException("No Descriptors found.", "NotFoundError");
    return [
      {
        uuid: uuid(0x2901),
        readValue: () => this.#device.operate("read descriptor", () => view(text(description))),
        writeValue: () => Promise.reject(new DOMException("not permitted", "NotSupportedError")),
      },
    ];
  }

  async readValue() {
    if (this.#behaviour.blocked) throw new DOMException("blocklisted UUID", "SecurityError");
    return this.#device.operate(`read ${this.uuid.slice(0, 8)}`, () => {
      this.#set(this.#behaviour.read!());
      return this.value!;
    });
  }

  #write(name: string, value: Bytes) {
    const copy = value.slice();
    return this.#device.operate(`${name} ${this.uuid.slice(0, 8)} ${copy.byteLength}`, () =>
      this.#behaviour.write!(copy),
    );
  }

  writeValueWithResponse(value: Bytes) {
    return this.#write("write", value);
  }

  writeValueWithoutResponse(value: Bytes) {
    return this.#write("command", value);
  }

  startNotifications() {
    return this.#device.operate(`start ${this.uuid.slice(0, 8)}`, () => {
      this.notifying = true;
    });
  }

  stopNotifications() {
    return this.#device.operate(`stop ${this.uuid.slice(0, 8)}`, () => {
      this.notifying = false;
    });
  }
}
