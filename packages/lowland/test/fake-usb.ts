// SPDX-License-Identifier: MIT

import type {
  UsbConfiguration,
  UsbControlSetup,
  UsbDevice,
  UsbInResult,
} from "../src/usb/device.ts";

const le16 = (value: number) => [value & 0xff, value >> 8];

const dfu_ids = { vendor: 0x1209, product: 0xdf11 };
const FIRMWARE_CHUNK = 1024;

const strings = ["", "Lowland", "Fake board", "0001", "Loopback", "Firmware"];

// prettier-ignore
const interface_descriptors = [
  // Loopback: what goes out on endpoint 1 comes back in on it, and endpoint 2
  // is an endless counter that also discards.
  9, 4, 0, 0, 4, 0xff, 0, 0, 4,
  7, 5, 0x81, 2, ...le16(512), 0,
  7, 5, 0x01, 2, ...le16(512), 0,
  7, 5, 0x82, 2, ...le16(512), 0,
  7, 5, 0x02, 2, ...le16(512), 0,
  // Device firmware upgrade, already in DFU mode.
  9, 4, 1, 0, 0, 0xfe, 1, 2, 5,
  9, 0x21, 0x07, ...le16(1000), ...le16(FIRMWARE_CHUNK), ...le16(0x0110),
];
const configuration_descriptor = [
  ...[9, 2, ...le16(9 + interface_descriptors.length), 2, 1, 0, 0x80, 50],
  ...interface_descriptors,
];
// prettier-ignore
const device_descriptor = [
  18, 1, ...le16(0x0200), 0, 0, 0, 64, ...le16(dfu_ids.vendor), ...le16(dfu_ids.product),
  ...le16(0x0100), 1, 2, 3, 1,
];

function string_descriptor(index: number) {
  if (index === 0) return [4, 3, ...le16(0x0409)];
  const text = strings[index];
  if (text === undefined) return undefined;
  const units = Array.from(text, (character) => le16(character.charCodeAt(0))).flat();
  return [2 + units.length, 3, ...units];
}

const ok = (data: ArrayLike<number>): UsbInResult => ({
  status: "ok",
  data: new DataView(Uint8Array.from(data).buffer),
});

/**
 * A board with a loopback interface and a firmware loader, behind WebUSB's
 * interface. It enforces the rules Chromium does: no control transfers before
 * a configuration is selected, no standard OUT requests at all, and no
 * transfers on an interface that is not claimed. Pending reads never cancel.
 */
export class FakeUsbDevice implements UsbDevice {
  readonly usbVersionMajor = 2;
  readonly vendorId = dfu_ids.vendor;
  readonly productId = dfu_ids.product;
  readonly productName = strings[2];
  opened = false;
  configuration: UsbConfiguration | null = null;
  readonly configurations: UsbConfiguration[];
  /** Firmware the guest wrote with DFU. */
  firmware = new Uint8Array();
  readonly calls: string[] = [];

  #claimed = new Set<number>();
  #loopback: Uint8Array[] = [];
  #readers: { length: number; resolve: (result: UsbInResult) => void }[] = [];
  #counter = 0;
  #download: Uint8Array[] = [];
  #dfu_state = 2;

  constructor() {
    const claimed = this.#claimed;
    const entry = (interfaceNumber: number, endpoints: { type: string; packetSize: number }[]) => ({
      interfaceNumber,
      get claimed() {
        return claimed.has(interfaceNumber);
      },
      alternates: [{ endpoints }],
    });
    this.configurations = [
      {
        configurationValue: 1,
        interfaces: [entry(0, [{ type: "bulk", packetSize: 512 }]), entry(1, [])],
      },
    ];
  }

  async open() {
    this.opened = true;
  }

  async close() {
    this.opened = false;
    this.#claimed.clear();
  }

  async selectConfiguration(value: number) {
    this.calls.push(`selectConfiguration ${value}`);
    this.configuration = this.configurations.find((c) => c.configurationValue === value) ?? null;
    if (!this.configuration) throw new DOMException("no such configuration", "NotFoundError");
  }

  async claimInterface(number: number) {
    this.calls.push(`claimInterface ${number}`);
    this.#claimed.add(number);
  }

  async selectAlternateInterface(number: number, alternate: number) {
    this.calls.push(`selectAlternateInterface ${number} ${alternate}`);
    this.#require(number);
  }

  async clearHalt(direction: "in" | "out", endpoint: number) {
    this.calls.push(`clearHalt ${direction} ${endpoint}`);
  }

  #require(number: number) {
    if (!this.#claimed.has(number)) {
      throw new DOMException(`interface ${number} is not claimed`, "InvalidStateError");
    }
  }

  #check_control({ requestType, recipient, index }: UsbControlSetup, out: boolean) {
    if (!this.configuration) throw new DOMException("not configured", "SecurityError");
    if (requestType === "standard" && out) throw new DOMException("blocked", "SecurityError");
    if (recipient === "interface") this.#require(index & 0xff);
  }

  async controlTransferIn(setup: UsbControlSetup, length: number): Promise<UsbInResult> {
    this.#check_control(setup, false);
    const { requestType, request, value } = setup;
    let data: ArrayLike<number> | undefined;
    if (requestType === "standard" && request === 6) {
      if (value >> 8 === 1) data = device_descriptor;
      if (value >> 8 === 2) data = configuration_descriptor;
      if (value >> 8 === 3) data = string_descriptor(value & 0xff);
    } else if (requestType === "standard" && request === 0) {
      data = [0, 0]; // GET_STATUS: bus powered, not halted
    } else if (requestType === "class") {
      data = this.#dfu_in(request, value, length);
    }
    return data ? ok(Array.from(data).slice(0, length)) : { status: "stall" };
  }

  async controlTransferOut(setup: UsbControlSetup, data = new Uint8Array()) {
    this.#check_control(setup, true);
    const { requestType, request } = setup;
    if (requestType !== "class" || !this.#dfu_out(request, data)) {
      return { status: "stall" as const, bytesWritten: 0 };
    }
    return { status: "ok" as const, bytesWritten: data.byteLength };
  }

  // DFU 1.1: 2 is idle, 3 to 5 are a download, 9 is an upload.
  #dfu_in(request: number, block: number, length: number): ArrayLike<number> | undefined {
    if (request === 3) {
      if (this.#dfu_state === 3) this.#dfu_state = 5;
      if (this.#dfu_state === 6) this.#dfu_state = 2;
      return [0, 1, 0, 0, this.#dfu_state, 0];
    }
    if (request === 5) return [this.#dfu_state];
    if (request === 2) {
      const chunk = this.firmware.subarray(block * FIRMWARE_CHUNK, block * FIRMWARE_CHUNK + length);
      this.#dfu_state = chunk.byteLength < length ? 2 : 9;
      return chunk;
    }
    return undefined;
  }

  #dfu_out(request: number, data: Uint8Array) {
    if (request === 1 && data.byteLength > 0) {
      if (this.#dfu_state === 2) this.#download = [];
      this.#download.push(data.slice());
      this.#dfu_state = 3;
      return true;
    }
    if (request === 1) {
      this.firmware = new Uint8Array(this.#download.flatMap((chunk) => Array.from(chunk)));
      this.#dfu_state = 6;
      return true;
    }
    // Clear status, and abort.
    if (request === 4 || request === 6) this.#dfu_state = 2;
    return request === 4 || request === 6;
  }

  async transferIn(endpoint: number, length: number): Promise<UsbInResult> {
    this.#require(0);
    if (endpoint === 2) {
      const data = new Uint8Array(length);
      const words = new Uint32Array(data.buffer, 0, length >> 2);
      for (let i = 0; i < words.length; i++) words[i] = this.#counter++;
      return { status: "ok", data: new DataView(data.buffer) };
    }
    return new Promise((resolve) => {
      this.#readers.push({ length, resolve });
      this.#match();
    });
  }

  async transferOut(endpoint: number, data: Uint8Array) {
    this.#require(0);
    if (endpoint === 1) this.inject(data);
    return { status: "ok" as const, bytesWritten: data.byteLength };
  }

  /** Makes the device send `data` on endpoint 1. */
  inject(data: Uint8Array) {
    this.#loopback.push(data.slice());
    this.#match();
  }

  #match() {
    while (this.#loopback.length > 0 && this.#readers.length > 0) {
      const { length, resolve } = this.#readers.shift()!;
      const data = this.#loopback.shift()!;
      if (data.byteLength > length) this.#loopback.unshift(data.subarray(length));
      resolve(ok(data.subarray(0, length)));
    }
  }
}
