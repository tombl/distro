// SPDX-License-Identifier: MIT

// A Bluetooth LE controller (Bluetooth Core, Vol 4, Part E) without a radio.
// The peripherals in its range are the devices the browser has granted. A link
// carries L2CAP to an ATT server that stands in for the peripheral.

import { AttServer, type GattServer } from "./att.ts";

/** The part of Web Bluetooth's `BluetoothDevice` that a guest needs. */
export interface BluetoothDeviceLike extends EventTarget {
  readonly id: string;
  readonly name?: string | undefined;
  readonly gatt?: GattServer | undefined;
}

/** A Bluetooth device in range of the guest. */
export interface BluetoothPeripheral {
  /**
   * The random address the guest sees the device at. Browsers do not tell the
   * real one, so it comes from the device's ID and stays the same with it.
   */
  readonly address: string;
  /** Disconnects the device and takes it out of range. */
  remove(): void;
}

const Packet = { COMMAND: 1, ACL: 2, EVENT: 4 } as const;

const Command = {
  DISCONNECT: 0x0406,
  READ_REMOTE_VERSION: 0x041d,
  SET_EVENT_MASK: 0x0c01,
  RESET: 0x0c03,
  READ_LOCAL_NAME: 0x0c14,
  READ_LOCAL_VERSION: 0x1001,
  READ_LOCAL_COMMANDS: 0x1002,
  READ_LOCAL_FEATURES: 0x1003,
  READ_BD_ADDR: 0x1009,
  LE_SET_EVENT_MASK: 0x2001,
  LE_READ_BUFFER_SIZE: 0x2002,
  LE_READ_LOCAL_FEATURES: 0x2003,
  LE_SET_RANDOM_ADDRESS: 0x2005,
  LE_SET_SCAN_PARAMETERS: 0x200b,
  LE_SET_SCAN_ENABLE: 0x200c,
  LE_CREATE_CONNECTION: 0x200d,
  LE_CREATE_CONNECTION_CANCEL: 0x200e,
  LE_READ_ACCEPT_LIST_SIZE: 0x200f,
  LE_CLEAR_ACCEPT_LIST: 0x2010,
  LE_ADD_TO_ACCEPT_LIST: 0x2011,
  LE_REMOVE_FROM_ACCEPT_LIST: 0x2012,
  LE_CONNECTION_UPDATE: 0x2013,
  LE_READ_REMOTE_FEATURES: 0x2016,
  LE_READ_SUPPORTED_STATES: 0x201c,
} as const;

/** The byte and bit of each optional command in Read Local Supported Commands. */
const supported_commands: [byte: number, bits: number][] = [
  [0, 0x20], // Disconnect
  [2, 0x80], // Read Remote Version Information
  [5, 0xc0], // Set Event Mask, Reset
  [14, 0x28], // Read Local Version, Features
  [15, 0x02], // Read BD_ADDR
  [25, 0x17], // LE event mask, buffer size, features, random address
  [26, 0xfc], // LE scan, connection, cancel, accept list size and clear
  [27, 0x27], // LE accept list add and remove, connection update, remote features
  [28, 0x08], // LE Read Supported States
];

const Event = {
  DISCONNECTION_COMPLETE: 0x05,
  READ_REMOTE_VERSION_COMPLETE: 0x0c,
  COMMAND_COMPLETE: 0x0e,
  COMMAND_STATUS: 0x0f,
  COMPLETED_PACKETS: 0x13,
  LE_META: 0x3e,
} as const;

const LeEvent = {
  CONNECTION_COMPLETE: 1,
  ADVERTISING_REPORT: 2,
  CONNECTION_UPDATE_COMPLETE: 3,
  READ_REMOTE_FEATURES_COMPLETE: 4,
} as const;

const Status = {
  OK: 0,
  UNKNOWN_COMMAND: 0x01,
  UNKNOWN_CONNECTION: 0x02,
  CONNECTION_TIMEOUT: 0x08,
  COMMAND_DISALLOWED: 0x0c,
  LOCAL_HOST_TERMINATED: 0x16,
  FAILED_TO_ESTABLISH: 0x3e,
} as const;

const Channel = { ATT: 4, SIGNALING: 5, SECURITY: 6 } as const;

// Bluetooth 4.0, the first with LE.
const VERSION = 6;
const NO_MANUFACTURER = 0xffff;
const RANDOM_ADDRESS = 1;
// The longest ATT packet is 517 bytes, so no L2CAP frame needs fragments.
const ACL_LENGTH = 960;
const ACL_PACKETS = 8;

const le16 = (value: number) => [value & 0xff, value >> 8];
const read_u16 = (data: Uint8Array, offset: number) => data[offset]! | (data[offset + 1]! << 8);

/** A static random address made from a device's ID. */
function static_address(id: string) {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(id)) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  }
  const address = Array.from({ length: 6 }, (_, index) =>
    Number((hash >> BigInt(index * 8)) & 255n),
  );
  // The two top bits mark a static random address.
  address[5]! |= 0xc0;
  return address;
}

const format_address = (address: number[]) =>
  address
    .toReversed()
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join(":")
    .toUpperCase();

interface Peripheral {
  readonly device: BluetoothDeviceLike;
  readonly gatt: GattServer;
  readonly address: number[];
  readonly handle: number;
  link?: { att: AttServer | undefined };
}

export class HciController {
  #send: (packet: Uint8Array) => void;
  #peripherals = new Map<string, Peripheral>();
  #next_handle = 1;
  #scanning = false;
  /** The peripheral that LE Create Connection is waiting for. */
  #connecting: Peripheral | undefined;

  constructor(send: (packet: Uint8Array) => void) {
    this.#send = send;
  }

  /** Brings a device into range. */
  add(device: BluetoothDeviceLike): BluetoothPeripheral {
    if (!device.gatt) throw new TypeError("the Bluetooth device has no GATT server");
    const address = static_address(device.id);
    const key = format_address(address);
    if (this.#peripherals.has(key)) throw new Error("the Bluetooth device is already in range");
    const peripheral: Peripheral = {
      device,
      gatt: device.gatt,
      address,
      handle: this.#next_handle++,
    };
    this.#peripherals.set(key, peripheral);
    const lost = () => this.#lost(peripheral, Status.CONNECTION_TIMEOUT);
    device.addEventListener("gattserverdisconnected", lost);
    if (this.#scanning) this.#advertise(peripheral);
    return {
      address: key,
      remove: () => {
        if (this.#peripherals.get(key) !== peripheral) return;
        this.#peripherals.delete(key);
        device.removeEventListener("gattserverdisconnected", lost);
        lost();
        peripheral.gatt.disconnect();
      },
    };
  }

  /** Drops every link, and forgets what the host has set up. */
  reset() {
    this.#scanning = false;
    this.#connecting = undefined;
    for (const peripheral of this.#peripherals.values()) {
      if (!peripheral.link) continue;
      peripheral.link.att?.close();
      delete peripheral.link;
      peripheral.gatt.disconnect();
    }
  }

  receive(packet: Uint8Array) {
    if (packet[0] === Packet.COMMAND) this.#command(read_u16(packet, 1), packet.subarray(4));
    if (packet[0] === Packet.ACL) this.#acl(packet.subarray(1));
  }

  #event(event: number, ...parameters: number[]) {
    this.#send(Uint8Array.of(Packet.EVENT, event, parameters.length, ...parameters));
  }

  #complete(command: number, ...parameters: number[]) {
    this.#event(Event.COMMAND_COMPLETE, 1, ...le16(command), ...parameters);
  }

  #status(command: number, status: number) {
    this.#event(Event.COMMAND_STATUS, status, 1, ...le16(command));
  }

  #command(command: number, parameters: Uint8Array) {
    switch (command) {
      case Command.RESET:
        this.reset();
        return this.#complete(command, Status.OK);

      case Command.SET_EVENT_MASK:
      case Command.LE_SET_EVENT_MASK:
      case Command.LE_SET_RANDOM_ADDRESS:
      case Command.LE_SET_SCAN_PARAMETERS:
      // The host checks every report itself, so the list only saves power.
      case Command.LE_CLEAR_ACCEPT_LIST:
      case Command.LE_ADD_TO_ACCEPT_LIST:
      case Command.LE_REMOVE_FROM_ACCEPT_LIST:
        return this.#complete(command, Status.OK);

      case Command.READ_LOCAL_NAME: {
        const name = new Uint8Array(248);
        name.set(new TextEncoder().encode("Lowland"));
        return this.#complete(command, Status.OK, ...name);
      }
      case Command.READ_LOCAL_VERSION:
        return this.#complete(
          command,
          ...[Status.OK, VERSION, 0, 0, VERSION, ...le16(NO_MANUFACTURER), 0, 0],
        );
      case Command.READ_LOCAL_COMMANDS: {
        const commands = new Uint8Array(64);
        for (const [byte, bits] of supported_commands) commands[byte] = bits;
        return this.#complete(command, Status.OK, ...commands);
      }
      case Command.READ_LOCAL_FEATURES:
        // LE, and no BR/EDR.
        return this.#complete(command, Status.OK, 0, 0, 0, 0, 0x60, 0, 0, 0);
      case Command.READ_BD_ADDR:
        // Locally administered, as nobody assigned it.
        return this.#complete(command, Status.OK, 1, 0, 0, 0, 0, 2);
      case Command.LE_READ_BUFFER_SIZE:
        return this.#complete(command, Status.OK, ...le16(ACL_LENGTH), ACL_PACKETS);
      case Command.LE_READ_LOCAL_FEATURES:
        return this.#complete(command, Status.OK, 0, 0, 0, 0, 0, 0, 0, 0);
      case Command.LE_READ_SUPPORTED_STATES:
        return this.#complete(command, Status.OK, 0xff, 0xff, 0xff, 0xff, 0xff, 0x03, 0, 0);
      case Command.LE_READ_ACCEPT_LIST_SIZE:
        return this.#complete(command, Status.OK, 255);

      case Command.LE_SET_SCAN_ENABLE:
        this.#scanning = parameters[0] === 1;
        this.#complete(command, Status.OK);
        if (this.#scanning) {
          for (const peripheral of this.#peripherals.values()) this.#advertise(peripheral);
        }
        return;

      case Command.LE_CREATE_CONNECTION: {
        if (this.#connecting) return this.#status(command, Status.COMMAND_DISALLOWED);
        this.#status(command, Status.OK);
        const peripheral = this.#peripherals.get(format_address([...parameters.subarray(6, 12)]));
        // A device out of range keeps the host waiting until it cancels.
        if (peripheral) void this.#connect(peripheral);
        return;
      }
      case Command.LE_CREATE_CONNECTION_CANCEL: {
        const peripheral = this.#connecting;
        this.#connecting = undefined;
        this.#complete(command, Status.OK);
        this.#connection_complete(Status.UNKNOWN_CONNECTION, peripheral);
        // This also stops an attempt to connect.
        peripheral?.gatt.disconnect();
        return;
      }
    }

    const peripheral = this.#find(read_u16(parameters, 0));
    const handle = le16(read_u16(parameters, 0));
    switch (command) {
      case Command.DISCONNECT:
        if (!peripheral) return this.#status(command, Status.UNKNOWN_CONNECTION);
        this.#status(command, Status.OK);
        this.#lost(peripheral, Status.LOCAL_HOST_TERMINATED);
        peripheral.gatt.disconnect();
        return;
      case Command.READ_REMOTE_VERSION:
        this.#status(command, Status.OK);
        return this.#event(
          Event.READ_REMOTE_VERSION_COMPLETE,
          ...[Status.OK, ...handle, VERSION, ...le16(NO_MANUFACTURER), 0, 0],
        );
      case Command.LE_READ_REMOTE_FEATURES:
        this.#status(command, Status.OK);
        return this.#event(
          Event.LE_META,
          ...[LeEvent.READ_REMOTE_FEATURES_COMPLETE, Status.OK, ...handle, 0, 0, 0, 0, 0, 0, 0, 0],
        );
      case Command.LE_CONNECTION_UPDATE:
        // The browser sets the real interval. Agree to the longest one asked for.
        this.#status(command, Status.OK);
        return this.#event(
          Event.LE_META,
          ...[LeEvent.CONNECTION_UPDATE_COMPLETE, Status.OK, ...handle],
          ...parameters.subarray(4, 10),
        );
    }
    this.#complete(command, Status.UNKNOWN_COMMAND);
  }

  #find(handle: number) {
    for (const peripheral of this.#peripherals.values()) {
      if (peripheral.handle === handle && peripheral.link) return peripheral;
    }
    return undefined;
  }

  #advertise({ device, address }: Peripheral) {
    // An advertisement has 31 bytes: three of flags, two of header, a name.
    const name = new TextEncoder().encode(device.name ?? "").subarray(0, 26);
    const data = [2, 0x01, 0x06, name.length + 1, 0x09, ...name];
    const RSSI_UNKNOWN = 127;
    this.#event(
      Event.LE_META,
      ...[LeEvent.ADVERTISING_REPORT, 1, 0, RANDOM_ADDRESS, ...address],
      ...[data.length, ...data, RSSI_UNKNOWN],
    );
  }

  async #connect(peripheral: Peripheral) {
    this.#connecting = peripheral;
    let status: number = Status.OK;
    try {
      await peripheral.gatt.connect();
    } catch (error) {
      console.warn("the Bluetooth device did not connect:", error);
      status = Status.FAILED_TO_ESTABLISH;
    }
    if (this.#connecting !== peripheral) return;
    this.#connecting = undefined;
    if (status === Status.OK) {
      const link: Peripheral["link"] = { att: undefined };
      peripheral.link = link;
      link.att = new AttServer(peripheral.gatt, (pdu) => {
        if (peripheral.link === link) this.#l2cap(peripheral, Channel.ATT, ...pdu);
      });
    }
    this.#connection_complete(status, peripheral);
  }

  #connection_complete(status: number, peripheral: Peripheral | undefined) {
    this.#event(
      Event.LE_META,
      ...[LeEvent.CONNECTION_COMPLETE, status, ...le16(peripheral?.handle ?? 0)],
      // The host is the central. The interval, latency and timeout are made up.
      ...[0, RANDOM_ADDRESS, ...(peripheral?.address ?? [0, 0, 0, 0, 0, 0])],
      ...[...le16(24), ...le16(0), ...le16(500), 0],
    );
  }

  #lost(peripheral: Peripheral, reason: number) {
    if (!peripheral.link) return;
    peripheral.link.att?.close();
    delete peripheral.link;
    this.#event(Event.DISCONNECTION_COMPLETE, ...[Status.OK, ...le16(peripheral.handle), reason]);
  }

  #l2cap({ handle }: Peripheral, channel: number, ...payload: number[]) {
    // 2: the first packet of a frame, as a controller sends it.
    this.#send(
      Uint8Array.of(
        ...[Packet.ACL, ...le16(handle | (2 << 12)), ...le16(payload.length + 4)],
        ...[...le16(payload.length), ...le16(channel), ...payload],
      ),
    );
  }

  #acl(packet: Uint8Array) {
    const handle = read_u16(packet, 0) & 0xfff;
    this.#event(Event.COMPLETED_PACKETS, 1, ...le16(handle), 1, 0);
    const peripheral = this.#find(handle);
    if (!peripheral) return;
    const channel = read_u16(packet, 6);
    const payload = packet.slice(8, 8 + read_u16(packet, 4));
    if (channel === Channel.ATT) peripheral.link!.att!.receive(payload);
    if (channel === Channel.SIGNALING && payload[0] !== 1) {
      // Command Reject: not understood.
      this.#l2cap(peripheral, channel, 1, payload[1]!, 2, 0, 0, 0);
    }
    // Pairing Request. The browser and its system pair by themselves.
    if (channel === Channel.SECURITY && payload[0] === 1) {
      const PAIRING_FAILED = 5;
      const NOT_SUPPORTED = 5;
      this.#l2cap(peripheral, channel, PAIRING_FAILED, NOT_SUPPORTED);
    }
  }
}
