// SPDX-License-Identifier: MIT

import type { SerialPortLike } from "../src/usb/serial.ts";

/**
 * A serial port with a board behind it, following the WebSerial
 * specification's rules: the line coding is fixed while the port is open, and
 * every stream belongs to one opening. Whatever the board sends at the wrong
 * baud rate is garbage.
 */
export class FakeSerialPort extends EventTarget implements SerialPortLike {
  readable: ReadableStream<Uint8Array<ArrayBuffer>> | null = null;
  writable: WritableStream<Uint8Array> | null = null;
  /** Every `open()` and `setSignals()`, in order. */
  readonly log: string[] = [];
  readonly input = { dataCarrierDetect: false, dataSetReady: false, ringIndicator: false };
  #controller: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>> | undefined;
  #on_write: (data: Uint8Array, port: FakeSerialPort) => void | Promise<void>;
  #baud: number;
  #garbled = false;

  constructor(
    on_write: (data: Uint8Array, port: FakeSerialPort) => void | Promise<void>,
    baud = 115200,
  ) {
    super();
    this.#on_write = on_write;
    this.#baud = baud;
  }

  getInfo() {
    return { usbVendorId: 0x2341, usbProductId: 0x0043 };
  }

  async open(options: Parameters<SerialPortLike["open"]>[0]) {
    if (this.#controller) throw new DOMException("already open", "InvalidStateError");
    const { baudRate, dataBits = 8, stopBits = 1, parity = "none" } = options;
    this.log.push(`open ${baudRate} ${dataBits}${parity[0]!.toUpperCase()}${stopBits}`);
    this.#garbled = baudRate !== this.#baud;
    this.#open_readable();
    this.writable = new WritableStream({
      write: (chunk) => this.#on_write(this.#line(chunk), this),
    });
  }

  #open_readable() {
    this.readable = new ReadableStream({
      start: (controller) => {
        this.#controller = controller;
      },
    });
  }

  #line(data: Uint8Array) {
    return this.#garbled ? data.map((byte) => byte ^ 0xa5) : data;
  }

  /** The board sends data. */
  send(data: Uint8Array | string) {
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
    this.#controller?.enqueue(new Uint8Array(this.#line(bytes)));
  }

  /** A line error: the current stream fails and the port makes a new one. */
  fail(name: string) {
    const failed = this.#controller;
    this.#open_readable();
    failed?.error(new DOMException(name, name));
  }

  async close() {
    if (!this.#controller) throw new DOMException("not open", "InvalidStateError");
    if (this.readable?.locked || this.writable?.locked) {
      throw new TypeError("cannot close a locked stream");
    }
    this.#controller = undefined;
    this.readable = null;
    this.writable = null;
    this.log.push("close");
  }

  async setSignals(signals: object) {
    if (!this.#controller) throw new DOMException("not open", "InvalidStateError");
    const names = { dataTerminalReady: "DTR", requestToSend: "RTS", break: "BRK" };
    this.log.push(
      Object.entries(signals)
        .map(([name, on]) => `${names[name as keyof typeof names]}${on ? "+" : "-"}`)
        .join(" "),
    );
  }

  async getSignals() {
    if (!this.#controller) throw new DOMException("not open", "InvalidStateError");
    return { ...this.input, clearToSend: true };
  }
}
