// SPDX-License-Identifier: MIT

// A WebSerial port as a USB modem (CDC-ACM, USB PSTN subclass 1.2). The
// kernel's cdc_acm driver turns it into /dev/ttyACM*, and the class has
// requests for all that WebSerial can set: line coding, DTR, RTS and break.

import type { UsbConfiguration, UsbControlSetup, UsbDevice, UsbInResult } from "./device.ts";

type Signals = { dataTerminalReady?: boolean; requestToSend?: boolean; break?: boolean };

/** The part of WebSerial's `SerialPort` that a guest needs. */
export interface SerialPortLike {
  readonly readable: ReadableStream<Uint8Array> | null;
  readonly writable: WritableStream<Uint8Array> | null;
  getInfo(): { usbVendorId?: number; usbProductId?: number };
  open(options: {
    baudRate: number;
    dataBits?: number;
    stopBits?: number;
    parity?: "none" | "even" | "odd";
    bufferSize?: number;
  }): Promise<void>;
  close(): Promise<void>;
  setSignals(signals: Signals): Promise<void>;
  getSignals(): Promise<{
    dataCarrierDetect: boolean;
    dataSetReady: boolean;
    ringIndicator: boolean;
  }>;
}

const DATA_ENDPOINT = 1;
const NOTIFY_ENDPOINT = 2;
const PACKET_SIZE = 512;
const NOTIFY_SIZE = 16;
const BUFFER_SIZE = 64 * 1024;
const SIGNAL_POLL_MS = 100;

const Request = {
  GET_STATUS: 0x00,
  GET_DESCRIPTOR: 0x06,
  SET_LINE_CODING: 0x20,
  GET_LINE_CODING: 0x21,
  SET_CONTROL_LINE_STATE: 0x22,
  SEND_BREAK: 0x23,
} as const;

const State = { DCD: 1, DSR: 2, BREAK: 4, RING: 8, FRAMING: 16, PARITY: 32, OVERRUN: 64 } as const;

/** What a stream error from WebSerial means. The port stays usable after one. */
const line_errors: Record<string, number> = {
  BreakError: State.BREAK,
  FramingError: State.FRAMING,
  ParityError: State.PARITY,
  BufferOverrunError: State.OVERRUN,
};

const le16 = (value: number) => [value & 0xff, value >> 8];

const strings = ["", "Lowland", "WebSerial port"];

function device_descriptor(vendor: number, product: number) {
  // prettier-ignore
  return Uint8Array.of(
    18, 1, ...le16(0x0200), 2, 0, 0, 64, ...le16(vendor), ...le16(product), ...le16(0x0100),
    1, 2, 0, 1,
  );
}

// prettier-ignore
const interface_descriptors = [
  // Communications interface: class 2, abstract control model.
  9, 4, 0, 0, 1, 2, 2, 0, 0,
  5, 0x24, 0x00, ...le16(0x0110),
  5, 0x24, 0x01, 0, 1,
  4, 0x24, 0x02, 0x06, // line coding, control line state and break
  5, 0x24, 0x06, 0, 1,
  7, 5, 0x80 | NOTIFY_ENDPOINT, 3, ...le16(NOTIFY_SIZE), 9,
  // Data interface.
  9, 4, 1, 0, 2, 10, 0, 0, 0,
  7, 5, 0x80 | DATA_ENDPOINT, 2, ...le16(PACKET_SIZE), 0,
  7, 5, DATA_ENDPOINT, 2, ...le16(PACKET_SIZE), 0,
];
const configuration_descriptor = Uint8Array.of(
  ...[9, 2, ...le16(9 + interface_descriptors.length), 2, 1, 0, 0x80, 50],
  ...interface_descriptors,
);

function string_descriptor(index: number) {
  if (index === 0) return Uint8Array.of(4, 3, ...le16(0x0409));
  const text = strings[index];
  if (text === undefined) return undefined;
  const units = Array.from(text, (character) => le16(character.charCodeAt(0))).flat();
  return Uint8Array.of(2 + units.length, 3, ...units);
}

const configuration: UsbConfiguration = {
  configurationValue: 1,
  interfaces: [
    {
      interfaceNumber: 0,
      claimed: true,
      alternates: [{ endpoints: [{ type: "interrupt", packetSize: NOTIFY_SIZE }] }],
    },
    {
      interfaceNumber: 1,
      claimed: true,
      alternates: [{ endpoints: [{ type: "bulk", packetSize: PACKET_SIZE }] }],
    },
  ],
};

const ok = (data: Uint8Array): UsbInResult => ({
  status: "ok",
  data: new DataView(data.buffer, data.byteOffset, data.byteLength),
});

class SerialUsbDevice implements UsbDevice {
  readonly usbVersionMajor = 2;
  readonly configuration = configuration;
  readonly configurations = [configuration];
  opened = false;

  #port: SerialPortLike;
  /** dwDTERate, bCharFormat, bParityType, bDataBits. */
  #coding = Uint8Array.of(0x80, 0x25, 0, 0, 0, 0, 8);
  #signals: Signals = {};
  #reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  #writer: WritableStreamDefaultWriter<Uint8Array> | undefined;
  #leftover: Uint8Array | undefined;
  /** Resolves when the port is open. Replaced when it closes. */
  #ready = Promise.withResolvers<void>();
  /** Runs one read, write or port change at a time, each kind on its own. */
  #reads = Promise.resolve();
  #writes = Promise.resolve();
  #line_error = 0;
  #reported_state = 0;

  constructor(port: SerialPortLike) {
    this.#port = port;
    void this.#ready.promise.catch(() => {});
  }

  async open() {
    this.opened = true;
  }

  async close() {
    this.opened = false;
    this.#ready.reject(new Error("the serial port is closed"));
    // An open port has already resolved it.
    this.#ready = Promise.withResolvers();
    void this.#ready.promise.catch(() => {});
    this.#ready.reject(new Error("the serial port is closed"));
    await this.#close_port();
  }

  async selectConfiguration() {}
  async claimInterface() {}
  async selectAlternateInterface() {}
  async clearHalt() {}

  async #open_port() {
    const view = new DataView(this.#coding.buffer);
    await this.#port.open({
      baudRate: view.getUint32(0, true),
      // WebSerial knows neither 1.5 stop bits nor mark and space parity.
      stopBits: view.getUint8(4) === 2 ? 2 : 1,
      parity: (["none", "odd", "even"] as const)[view.getUint8(5)] ?? "none",
      dataBits: view.getUint8(6) === 7 ? 7 : 8,
      bufferSize: BUFFER_SIZE,
    });
    await this.#apply_signals(this.#signals);
    this.#writer = this.#port.writable!.getWriter();
    this.#ready.resolve();
  }

  async #close_port() {
    const writer = this.#writer;
    if (!writer) return;
    this.#writer = undefined;
    // Closing the writer waits until the bytes have left the port.
    await writer.close().catch(() => {});
    writer.releaseLock();
    const reader = this.#reader;
    await reader?.cancel().catch(() => {});
    reader?.releaseLock();
    await this.#port.close();
  }

  /** WebSerial fixes the line coding when a port opens, so changing it reopens the port. */
  #change_port(change: () => void) {
    const done = this.#writes.then(async () => {
      if (this.#writer) {
        this.#ready = Promise.withResolvers();
        void this.#ready.promise.catch(() => {});
        await this.#close_port();
      }
      change();
      await this.#open_port();
    });
    this.#writes = done.catch(() => {});
    return done;
  }

  async controlTransferIn({ request, value }: UsbControlSetup, length: number) {
    let data: Uint8Array | undefined;
    if (request === Request.GET_STATUS) data = new Uint8Array(2);
    if (request === Request.GET_LINE_CODING) data = this.#coding;
    if (request === Request.GET_DESCRIPTOR) {
      const { usbVendorId, usbProductId } = this.#port.getInfo();
      if (value >> 8 === 1) data = device_descriptor(usbVendorId ?? 0x1d6b, usbProductId ?? 0x0104);
      if (value >> 8 === 2) data = configuration_descriptor;
      if (value >> 8 === 3) data = string_descriptor(value & 0xff);
    }
    return data ? ok(data.slice(0, length)) : { status: "stall" as const };
  }

  async controlTransferOut(setup: UsbControlSetup, data = new Uint8Array()) {
    const { request, value } = setup;
    if (request === Request.SET_LINE_CODING) {
      const same = data.every((byte, index) => byte === this.#coding[index]);
      if (!same) {
        if (this.#writer) await this.#change_port(() => this.#coding.set(data));
        else this.#coding.set(data);
      }
    } else if (request === Request.SET_CONTROL_LINE_STATE) {
      await this.#set_signals({
        dataTerminalReady: (value & 1) !== 0,
        requestToSend: (value & 2) !== 0,
      });
      // Raising DTR is how the driver opens the port. Lowering it does not
      // close the port, because tools also pulse DTR to reset a board.
      if (value & 1 && !this.#writer) await this.#change_port(() => {});
    } else if (request === Request.SEND_BREAK) {
      await this.#set_signals({ break: value !== 0 });
    } else {
      return { status: "stall" as const, bytesWritten: 0 };
    }
    return { status: "ok" as const, bytesWritten: data.byteLength };
  }

  async #set_signals(signals: Signals) {
    Object.assign(this.#signals, signals);
    if (this.#writer) await this.#apply_signals(signals);
  }

  async #apply_signals(signals: Signals) {
    if (Object.keys(signals).length === 0) return;
    // Not every port has modem lines, and one without them still carries data.
    await this.#port.setSignals(signals).catch((error: unknown) => {
      console.warn("the serial port refused its signals:", error);
    });
  }

  transferIn(endpoint: number, length: number): Promise<UsbInResult> {
    if (endpoint === NOTIFY_ENDPOINT) return this.#notification();
    const result = this.#reads.then(() => this.#receive(length));
    this.#reads = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  async #receive(length: number): Promise<UsbInResult> {
    while (!this.#leftover) {
      await this.#ready.promise;
      const { readable } = this.#port;
      if (!readable) {
        throw new Error("the serial port is disconnected");
      }
      this.#reader = readable.getReader();
      try {
        const { value } = await this.#reader.read();
        if (value?.byteLength) this.#leftover = value;
      } catch (error) {
        const state = line_errors[(error as Error).name];
        if (state === undefined) throw error;
        this.#line_error |= state;
      } finally {
        this.#reader.releaseLock();
        this.#reader = undefined;
      }
    }
    const data = this.#leftover.subarray(0, length);
    this.#leftover =
      data.byteLength < this.#leftover.byteLength ? this.#leftover.subarray(length) : undefined;
    return ok(data);
  }

  transferOut(_endpoint: number, data: Uint8Array) {
    const result = this.#writes.then(async () => {
      if (!this.#writer) throw new Error("the serial port is closed");
      await this.#writer.write(data);
      return { status: "ok" as const, bytesWritten: data.byteLength };
    });
    this.#writes = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  /** Waits for a change of the input signals. WebSerial has no event for one. */
  async #notification(): Promise<UsbInResult> {
    for (;;) {
      await this.#ready.promise;
      const signals = await this.#port.getSignals().catch(() => undefined);
      if (signals) {
        const state =
          (signals.dataCarrierDetect ? State.DCD : 0) |
          (signals.dataSetReady ? State.DSR : 0) |
          (signals.ringIndicator ? State.RING : 0);
        const error = this.#line_error;
        if (error !== 0 || state !== this.#reported_state) {
          this.#line_error = 0;
          this.#reported_state = state;
          return ok(Uint8Array.of(0xa1, 0x20, 0, 0, 0, 0, 2, 0, state | error, 0));
        }
      }
      await new Promise((resolve) => setTimeout(resolve, SIGNAL_POLL_MS));
    }
  }
}

/**
 * Presents a port granted by `navigator.serial.requestPort()` as a USB modem.
 * Attach it like any USB device, and it appears in the guest as
 * `/dev/ttyACM*`. The guest's `stty` settings, DTR, RTS and break reach the
 * port. The port must be closed, because each guest program chooses the baud
 * rate it opens with.
 */
export function serialUsbDevice(port: SerialPortLike): UsbDevice {
  return new SerialUsbDevice(port);
}
