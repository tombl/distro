// SPDX-License-Identifier: MIT

// The server half of USB/IP, answering the kernel's vhci-hcd driver.
// https://docs.kernel.org/usb/usbip_protocol.html
//
// Only the URB phase of the protocol is here. The discovery phase exists to
// tell the `usbip` tool which device to import, and the host already knows.

import type { VsockConnection } from "../devices/vsock.ts";
import type { UsbControlSetup, UsbDevice, UsbInResult, UsbTransferStatus } from "./device.ts";

const CMD_SUBMIT = 1;
const CMD_UNLINK = 2;
const RET_SUBMIT = 3;
const RET_UNLINK = 4;

const HEADER_SIZE = 48;
const ISO_DESCRIPTOR_SIZE = 16;

// Linux errno values, negated on the wire.
const EINVAL = 22;
const EPIPE = 32;
const EPROTO = 71;
const EOVERFLOW = 75;
const ECONNRESET = 104;

const errors: Record<UsbTransferStatus, number> = { ok: 0, stall: -EPIPE, babble: -EOVERFLOW };

const Request = { CLEAR_FEATURE: 1, SET_CONFIGURATION: 9, SET_INTERFACE: 11 } as const;

const request_types = ["standard", "class", "vendor"] as const;
const recipients = ["device", "interface", "endpoint", "other"] as const;

/** `enum usb_device_speed`, which vhci-hcd takes when a device is attached. */
export const UsbSpeed = { FULL: 2, HIGH: 3, SUPER: 5 } as const;

/** WebUSB does not report the speed, but the descriptors constrain it. */
export function device_speed(device: UsbDevice): number {
  if (device.usbVersionMajor >= 3) return UsbSpeed.SUPER;
  const endpoints = device.configurations.flatMap((configuration) =>
    configuration.interfaces.flatMap((entry) =>
      entry.alternates.flatMap((alternate) => alternate.endpoints),
    ),
  );
  // Full-speed bulk and interrupt packets are at most 64 bytes, and
  // high-speed bulk packets are always 512.
  const high = endpoints.some(({ type, packetSize }) => type !== "isochronous" && packetSize > 64);
  return high ? UsbSpeed.HIGH : UsbSpeed.FULL;
}

function bytes_of({ data }: UsbInResult) {
  return data ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array();
}

interface InRequest {
  seqnum: number;
  length: number;
}

type Reply = (seqnum: number, status: number, length: number, data?: Uint8Array) => void;

/**
 * The reads of one IN endpoint. WebUSB cannot cancel a transfer, but Linux
 * cancels them all the time: every read timeout does. So reads belong to the
 * endpoint rather than to the URB that caused them. One that outlives its URB
 * serves the next URB, and no data is lost.
 */
class InEndpoint {
  #read: (length: number) => Promise<UsbInResult>;
  #reply: Reply;
  #waiting: InRequest[] = [];
  /** Data that arrived, oldest first. `last` marks the end of a transfer. */
  #received: { data: Uint8Array; last: boolean; status: number }[] = [];
  #reading = 0;

  constructor(read: (length: number) => Promise<UsbInResult>, reply: Reply) {
    this.#read = read;
    this.#reply = reply;
  }

  submit(request: InRequest) {
    this.#waiting.push(request);
    this.#pump();
  }

  /** Whether the URB was still waiting, and so is now cancelled. */
  unlink(seqnum: number) {
    const index = this.#waiting.findIndex((request) => request.seqnum === seqnum);
    if (index < 0) return false;
    this.#waiting.splice(index, 1);
    return true;
  }

  #pump() {
    let missing = 0;
    while (this.#waiting.length > 0) {
      missing = this.#complete(this.#waiting[0]!);
      if (missing > 0) break;
      this.#waiting.shift();
    }
    for (let i = this.#reading; i < this.#waiting.length; i++) {
      void this.#start(i === 0 ? missing : this.#waiting[i]!.length);
    }
  }

  /** Answers `request` if enough has arrived, or returns how much is missing. */
  #complete({ seqnum, length }: InRequest) {
    let available = 0;
    let used = 0;
    let status = 0;
    let done = false;
    while (!done && used < this.#received.length) {
      const chunk = this.#received[used++]!;
      available += chunk.data.byteLength;
      status = chunk.status;
      done = chunk.last || available >= length;
    }
    if (!done) return length - available;

    const data = new Uint8Array(Math.min(available, length));
    let offset = 0;
    for (const chunk of this.#received.splice(0, used)) {
      const part = chunk.data.subarray(0, length - offset);
      data.set(part, offset);
      offset += part.byteLength;
      if (part.byteLength < chunk.data.byteLength) {
        this.#received.unshift({ ...chunk, data: chunk.data.subarray(part.byteLength) });
      }
    }
    this.#reply(seqnum, status, data.byteLength, data);
    return 0;
  }

  async #start(length: number) {
    this.#reading++;
    try {
      const result = await this.#read(length);
      const data = bytes_of(result);
      const status = errors[result.status ?? "ok"];
      this.#received.push({ data, last: status !== 0 || data.byteLength < length, status });
    } catch {
      // The device is gone or its interface is not claimed. A failure nobody
      // waits for must not fail a later URB.
      if (this.#waiting.length > 0) {
        this.#received.push({ data: new Uint8Array(), last: true, status: -EPROTO });
      }
    } finally {
      this.#reading--;
    }
    this.#pump();
  }
}

async function claim_interfaces(device: UsbDevice) {
  for (const { interfaceNumber, claimed } of device.configuration?.interfaces ?? []) {
    if (claimed) continue;
    // Browsers refuse protected classes, and the host OS may hold an
    // interface. The rest of the device still works.
    await device.claimInterface(interfaceNumber).catch((error: unknown) => {
      console.warn(`USB interface ${interfaceNumber} is unavailable:`, error);
    });
  }
}

/** Prepares a device to be served, so that its descriptors can be read. */
export async function open_device(device: UsbDevice) {
  if (!device.opened) await device.open();
  // Chromium refuses every control transfer to an unconfigured device.
  const [first] = device.configurations;
  if (!device.configuration && first) await device.selectConfiguration(first.configurationValue);
}

/** Runs a control transfer. Browsers want state changes as method calls. */
async function control(device: UsbDevice, setup_packet: DataView, out: Uint8Array<ArrayBuffer>) {
  const type = setup_packet.getUint8(0);
  const setup: UsbControlSetup = {
    requestType: request_types[(type >> 5) & 3] ?? "vendor",
    recipient: recipients[type & 0x1f] ?? "other",
    request: setup_packet.getUint8(1),
    value: setup_packet.getUint16(2, true),
    index: setup_packet.getUint16(4, true),
  };
  if (type & 0x80) {
    const result = await device.controlTransferIn(setup, setup_packet.getUint16(6, true));
    const data = bytes_of(result);
    return { status: errors[result.status ?? "ok"], length: data.byteLength, data };
  }
  if (setup.requestType === "standard") {
    if (setup.request === Request.SET_CONFIGURATION) {
      if (setup.value !== 0 && device.configuration?.configurationValue !== setup.value) {
        await device.selectConfiguration(setup.value);
      }
      await claim_interfaces(device);
    } else if (setup.request === Request.SET_INTERFACE) {
      await device.selectAlternateInterface(setup.index, setup.value);
    } else if (setup.request === Request.CLEAR_FEATURE && setup.recipient === "endpoint") {
      await device.clearHalt(setup.index & 0x80 ? "in" : "out", setup.index & 0xf);
    }
    // The rest is power management, which the host does for itself.
    return { status: 0, length: out.byteLength };
  }
  const result = await device.controlTransferOut(setup, out);
  return { status: errors[result.status ?? "ok"], length: result.bytesWritten };
}

/** Serves an open device to vhci-hcd until the connection closes. */
export async function serve_usbip(connection: VsockConnection, device: UsbDevice) {
  const endpoints = new Map<number, InEndpoint>();
  // OUT and control URBs in flight. An unlinked one runs on, but unanswered.
  const running = new Set<number>();
  let written = Promise.resolve();
  let failure: unknown;

  const send = (command: number, seqnum: number, status: number, length = 0, data?: Uint8Array) => {
    const packet = new Uint8Array(HEADER_SIZE + (data?.byteLength ?? 0));
    const header = new DataView(packet.buffer);
    header.setUint32(0, command);
    header.setUint32(4, seqnum);
    header.setInt32(20, status);
    header.setInt32(24, length);
    if (data) packet.set(data, HEADER_SIZE);
    written = written
      .then(() => connection.write(packet))
      .catch((error) => void (failure ??= error));
  };
  const reply: Reply = (seqnum, status, length, data) =>
    send(RET_SUBMIT, seqnum, status, length, data);

  const run = async (
    seqnum: number,
    transfer: () => Promise<{ status: number; length: number; data?: Uint8Array }>,
  ) => {
    running.add(seqnum);
    const result = await transfer().catch(() => ({ status: -EPIPE, length: 0, data: undefined }));
    if (running.delete(seqnum)) reply(seqnum, result.status, result.length, result.data);
  };

  while (!failure) {
    const bytes = await connection.readExactly(HEADER_SIZE);
    if (bytes.byteLength < HEADER_SIZE) break;
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const command = header.getUint32(0);
    const seqnum = header.getUint32(4);

    if (command === CMD_UNLINK) {
      const target = header.getUint32(20);
      const cancelled =
        running.delete(target) ||
        Array.from(endpoints.values()).some((endpoint) => endpoint.unlink(target));
      send(RET_UNLINK, seqnum, cancelled ? -ECONNRESET : 0);
      continue;
    }
    if (command !== CMD_SUBMIT) throw new Error(`unknown USB/IP command ${command}`);

    const is_in = header.getUint32(12) === 1;
    const number = header.getUint32(16);
    const length = header.getInt32(24);
    const iso_packets = header.getInt32(32);
    const out = new Uint8Array(await connection.readExactly(is_in ? 0 : length));

    if (iso_packets > 0) {
      // Browsers protect the audio and video classes, which are nearly all
      // the devices with isochronous endpoints.
      await connection.readExactly(iso_packets * ISO_DESCRIPTOR_SIZE);
      reply(seqnum, -EINVAL, 0);
    } else if (number === 0) {
      const setup_packet = new DataView(bytes.slice(40).buffer);
      void run(seqnum, () => control(device, setup_packet, out));
    } else if (is_in) {
      let endpoint = endpoints.get(number);
      if (!endpoint) {
        endpoint = new InEndpoint((wanted) => device.transferIn(number, wanted), reply);
        endpoints.set(number, endpoint);
      }
      endpoint.submit({ seqnum, length });
    } else {
      void run(seqnum, async () => {
        const result = await device.transferOut(number, out);
        return { status: errors[result.status ?? "ok"], length: result.bytesWritten };
      });
    }
  }
  if (failure) throw failure;
}
