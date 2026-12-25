// SPDX-License-Identifier: MIT

// An ATT server (Bluetooth Core, Vol 3, Part F) whose database is a device
// that the browser holds. Web Bluetooth stops at GATT, so this is where the
// guest's stack ends and the browser's begins.

/** The part of Web Bluetooth's `BluetoothRemoteGATTCharacteristic` in use. */
export interface GattCharacteristic extends EventTarget {
  readonly uuid: string;
  readonly value?: DataView | undefined;
  readonly properties: Readonly<
    Record<"broadcast" | "read" | "writeWithoutResponse" | "write" | "notify" | "indicate", boolean>
  >;
  getDescriptors(): Promise<GattDescriptor[]>;
  readValue(): Promise<DataView>;
  writeValueWithResponse(value: Uint8Array<ArrayBuffer>): Promise<void>;
  writeValueWithoutResponse(value: Uint8Array<ArrayBuffer>): Promise<void>;
  startNotifications(): Promise<unknown>;
  stopNotifications(): Promise<unknown>;
}

export interface GattDescriptor {
  readonly uuid: string;
  readValue(): Promise<DataView>;
  writeValue(value: Uint8Array<ArrayBuffer>): Promise<void>;
}

export interface GattServer {
  readonly connected: boolean;
  connect(): Promise<GattServer>;
  disconnect(): void;
  getPrimaryServices(): Promise<
    { readonly uuid: string; getCharacteristics(): Promise<GattCharacteristic[]> }[]
  >;
}

const Op = {
  ERROR: 0x01,
  MTU_REQUEST: 0x02,
  FIND_INFORMATION: 0x04,
  FIND_BY_TYPE_VALUE: 0x06,
  READ_BY_TYPE: 0x08,
  READ: 0x0a,
  READ_BLOB: 0x0c,
  READ_BY_GROUP_TYPE: 0x10,
  WRITE: 0x12,
  PREPARE_WRITE: 0x16,
  EXECUTE_WRITE: 0x18,
  NOTIFICATION: 0x1b,
  INDICATION: 0x1d,
  CONFIRMATION: 0x1e,
  WRITE_COMMAND: 0x52,
} as const;

const AttError = {
  INVALID_HANDLE: 0x01,
  READ_NOT_PERMITTED: 0x02,
  WRITE_NOT_PERMITTED: 0x03,
  REQUEST_NOT_SUPPORTED: 0x06,
  INVALID_OFFSET: 0x07,
  QUEUE_FULL: 0x09,
  NOT_FOUND: 0x0a,
  UNLIKELY: 0x0e,
  UNSUPPORTED_GROUP_TYPE: 0x10,
} as const;

class AttributeError extends Error {
  readonly code: number;
  constructor(code: number) {
    super(`ATT error ${code}`);
    this.code = code;
  }
}

const PRIMARY_SERVICE = 0x2800;
const CHARACTERISTIC = 0x2803;
const CLIENT_CONFIGURATION = 0x2902;

const DEFAULT_MTU = 23;
const MAX_MTU = 517;
// Enough for the longest value, 512 bytes, in the smallest packets.
const MAX_PREPARED = 32;

const BASE_UUID = "-0000-1000-8000-00805f9b34fb";

const le16 = (value: number) => [value & 0xff, value >> 8];
const read_u16 = (data: Uint8Array, offset: number) => data[offset]! | (data[offset + 1]! << 8);
const hex = (data: Uint8Array) =>
  Array.from(data, (byte) => byte.toString(16).padStart(2, "0")).join("");

/** A UUID as ATT sends it: two bytes for an assigned number, otherwise 16. */
function uuid_bytes(uuid: string) {
  const digits =
    uuid.startsWith("0000") && uuid.endsWith(BASE_UUID)
      ? uuid.slice(4, 8)
      : uuid.replaceAll("-", "");
  return Uint8Array.from(digits.match(/../g)!, (byte) => parseInt(byte, 16)).reverse();
}

const short_uuid = (value: number) => Uint8Array.from(le16(value));

interface Attribute {
  handle: number;
  type: Uint8Array;
  /** The last handle of a service. */
  end: number;
  /** A declaration's value. The value of anything else is on the device. */
  value?: Uint8Array;
  read?(): Promise<Uint8Array>;
  write?(value: Uint8Array<ArrayBuffer>, acknowledged: boolean): Promise<void>;
}

const bytes_of = (view: DataView) =>
  new Uint8Array(view.buffer, view.byteOffset, view.byteLength).slice();

export class AttServer {
  #send: (pdu: Uint8Array) => void;
  #attributes: Promise<Attribute[]>;
  #mtu = DEFAULT_MTU;
  /** ATT is sequential, and browsers fail GATT operations that overlap. */
  #queue = Promise.resolve();
  /** The last value read, which the rest of a long read continues. */
  #long_read: { handle: number; value: Uint8Array } | undefined;
  /** The parts of writes too long for one packet, until the client executes them. */
  #prepared: { attribute: Attribute; offset: number; part: Uint8Array }[] = [];
  #subscriptions = new AbortController();

  constructor(server: GattServer, send: (pdu: Uint8Array) => void) {
    this.#send = send;
    this.#attributes = this.#discover(server);
    void this.#attributes.catch(() => {});
  }

  close() {
    this.#subscriptions.abort();
  }

  receive(pdu: Uint8Array) {
    if (pdu[0] === Op.CONFIRMATION) return;
    this.#queue = this.#queue.then(async () => {
      try {
        const response = await this.#handle(pdu);
        if (response) this.#send(Uint8Array.from(response));
      } catch (error) {
        // A command has no response, not even an error.
        if (pdu[0] === Op.WRITE_COMMAND) return;
        const code = error instanceof AttributeError ? error.code : AttError.UNLIKELY;
        const handle = pdu.byteLength >= 3 ? read_u16(pdu, 1) : 0;
        this.#send(Uint8Array.of(Op.ERROR, pdu[0]!, ...le16(handle), code));
      }
    });
  }

  async #discover(server: GattServer) {
    const attributes: Attribute[] = [];
    const add = (type: Uint8Array, rest: Partial<Attribute>) => {
      const attribute = { handle: attributes.length + 1, type, end: 0, ...rest };
      attributes.push(attribute);
      return attribute;
    };
    for (const service of await server.getPrimaryServices()) {
      const declaration = add(short_uuid(PRIMARY_SERVICE), { value: uuid_bytes(service.uuid) });
      // Browsers reject when a list would be empty.
      for (const characteristic of await service.getCharacteristics().catch(() => [])) {
        await this.#add_characteristic(characteristic, add);
      }
      declaration.end = attributes.length;
    }
    return attributes;
  }

  async #add_characteristic(
    characteristic: GattCharacteristic,
    add: (type: Uint8Array, rest: Partial<Attribute>) => Attribute,
  ) {
    const { properties } = characteristic;
    const uuid = uuid_bytes(characteristic.uuid);
    const flags =
      (properties.broadcast ? 0x01 : 0) |
      (properties.read ? 0x02 : 0) |
      (properties.writeWithoutResponse ? 0x04 : 0) |
      (properties.write ? 0x08 : 0) |
      (properties.notify ? 0x10 : 0) |
      (properties.indicate ? 0x20 : 0);
    const declaration = add(short_uuid(CHARACTERISTIC), {});
    const handle = declaration.handle + 1;
    declaration.value = Uint8Array.of(flags, ...le16(handle), ...uuid);

    // A read fires the same event as a notification, just before it resolves.
    // Events during a read wait for it, so that its own can be left out.
    let held: Uint8Array[] | undefined;
    const notify = (value: Uint8Array) => {
      const op = properties.notify ? Op.NOTIFICATION : Op.INDICATION;
      this.#send(Uint8Array.of(op, ...le16(handle), ...value.subarray(0, this.#mtu - 3)));
    };
    add(uuid, {
      ...((properties.read && {
        read: async () => {
          held = [];
          try {
            const value = bytes_of(await characteristic.readValue());
            const own = held.findIndex((other) => hex(other) === hex(value));
            if (own >= 0) held.splice(own, 1);
            return value;
          } finally {
            const events = held;
            held = undefined;
            for (const value of events) if (subscribed) notify(value);
          }
        },
      }) ||
        {}),
      ...(((properties.write || properties.writeWithoutResponse) && {
        write: (value: Uint8Array<ArrayBuffer>, acknowledged: boolean) =>
          acknowledged
            ? characteristic.writeValueWithResponse(value)
            : characteristic.writeValueWithoutResponse(value),
      }) ||
        {}),
    });

    let subscribed = false;
    if (properties.notify || properties.indicate) {
      characteristic.addEventListener(
        "characteristicvaluechanged",
        () => {
          const value = bytes_of(characteristic.value!);
          if (held) held.push(value);
          else if (subscribed) notify(value);
        },
        { signal: this.#subscriptions.signal },
      );
      let configuration = Uint8Array.of(0, 0);
      add(short_uuid(CLIENT_CONFIGURATION), {
        read: async () => configuration,
        write: async (value) => {
          const wanted = value.some((byte) => byte !== 0);
          // Set first: a notification can arrive before the promise resolves.
          const before = subscribed;
          subscribed = wanted;
          try {
            if (wanted !== before) {
              await (wanted
                ? characteristic.startNotifications()
                : characteristic.stopNotifications());
            }
          } catch (error) {
            subscribed = before;
            throw error;
          }
          configuration = value;
        },
      });
    }

    for (const descriptor of await characteristic.getDescriptors().catch(() => [])) {
      const type = uuid_bytes(descriptor.uuid);
      // The browser owns the real client configuration.
      if (type.byteLength === 2 && read_u16(type, 0) === CLIENT_CONFIGURATION) continue;
      add(type, {
        read: async () => bytes_of(await descriptor.readValue()),
        write: (value) => descriptor.writeValue(value),
      });
    }
  }

  async #handle(pdu: Uint8Array): Promise<number[] | Uint8Array | undefined> {
    const op = pdu[0];
    if (op === Op.MTU_REQUEST) {
      this.#mtu = Math.max(DEFAULT_MTU, Math.min(MAX_MTU, read_u16(pdu, 1)));
      return [op + 1, ...le16(MAX_MTU)];
    }
    const attributes = await this.#attributes;
    switch (op) {
      case Op.FIND_INFORMATION: {
        const found = this.#range(attributes, pdu);
        const size = found[0]!.type.byteLength;
        return this.#list(
          [op + 1, size === 2 ? 1 : 2],
          found.map(({ handle, type }) => [...le16(handle), ...type]),
        );
      }
      case Op.FIND_BY_TYPE_VALUE: {
        const value = hex(pdu.subarray(7));
        const found = this.#range(attributes, pdu, pdu.subarray(5, 7)).filter(
          (attribute) => attribute.value && hex(attribute.value) === value,
        );
        return this.#list(
          [op + 1],
          found.map(({ handle, end }) => [...le16(handle), ...le16(end || handle)]),
        );
      }
      case Op.READ_BY_GROUP_TYPE: {
        const type = pdu.subarray(5);
        if (type.byteLength !== 2 || read_u16(type, 0) !== PRIMARY_SERVICE) {
          throw new AttributeError(AttError.UNSUPPORTED_GROUP_TYPE);
        }
        const items = this.#range(attributes, pdu, type).map(({ handle, end, value }) => [
          ...le16(handle),
          ...le16(end),
          ...value!,
        ]);
        return this.#list([op + 1, items[0]!.length], items);
      }
      case Op.READ_BY_TYPE: {
        const found = this.#range(attributes, pdu, pdu.subarray(5));
        // Only declarations come in lists. Reading a value costs a round trip.
        const all = found[0]!.value ? found.filter(({ value }) => value) : found.slice(0, 1);
        const items: number[][] = [];
        for (const attribute of all) {
          items.push([...le16(attribute.handle), ...(await this.#read(attribute))]);
        }
        const size = Math.min(items[0]!.length, this.#mtu - 2, 255);
        return this.#list([op + 1, size], [items[0]!.slice(0, size), ...items.slice(1)]);
      }
      case Op.READ: {
        const attribute = this.#find(attributes, pdu);
        const value = await this.#read(attribute);
        this.#long_read = { handle: attribute.handle, value };
        return [op + 1, ...value.subarray(0, this.#mtu - 1)];
      }
      case Op.READ_BLOB: {
        const attribute = this.#find(attributes, pdu);
        const offset = read_u16(pdu, 3);
        if (this.#long_read?.handle !== attribute.handle) {
          this.#long_read = { handle: attribute.handle, value: await this.#read(attribute) };
        }
        const { value } = this.#long_read;
        if (offset > value.byteLength) throw new AttributeError(AttError.INVALID_OFFSET);
        return [op + 1, ...value.subarray(offset, offset + this.#mtu - 1)];
      }
      case Op.WRITE:
      case Op.WRITE_COMMAND: {
        const attribute = this.#find(attributes, pdu);
        if (!attribute.write) throw new AttributeError(AttError.WRITE_NOT_PERMITTED);
        await attribute
          .write(pdu.slice(3), op === Op.WRITE)
          .catch(rethrow(AttError.WRITE_NOT_PERMITTED));
        return op === Op.WRITE ? [op + 1] : undefined;
      }
      case Op.PREPARE_WRITE: {
        const attribute = this.#find(attributes, pdu);
        if (!attribute.write) throw new AttributeError(AttError.WRITE_NOT_PERMITTED);
        if (this.#prepared.length >= MAX_PREPARED) throw new AttributeError(AttError.QUEUE_FULL);
        this.#prepared.push({ attribute, offset: read_u16(pdu, 3), part: pdu.slice(5) });
        return [op + 1, ...pdu.subarray(1)];
      }
      case Op.EXECUTE_WRITE: {
        const prepared = this.#prepared;
        this.#prepared = [];
        if (pdu[1] === 0) return [op + 1];
        const values = new Map<Attribute, number[]>();
        for (const { attribute, offset, part } of prepared) {
          const value = values.get(attribute) ?? [];
          if (offset !== value.length) throw new AttributeError(AttError.INVALID_OFFSET);
          value.push(...part);
          values.set(attribute, value);
        }
        for (const [attribute, value] of values) {
          await attribute.write!(Uint8Array.from(value), true).catch(
            rethrow(AttError.WRITE_NOT_PERMITTED),
          );
        }
        return [op + 1];
      }
      default:
        throw new AttributeError(AttError.REQUEST_NOT_SUPPORTED);
    }
  }

  /** The attributes in the handle range that starts most requests. */
  #range(attributes: Attribute[], pdu: Uint8Array, type?: Uint8Array) {
    const start = read_u16(pdu, 1);
    const end = read_u16(pdu, 3);
    const wanted = type && hex(type);
    const found = attributes.filter(
      (attribute) =>
        attribute.handle >= start &&
        attribute.handle <= end &&
        (wanted === undefined || hex(attribute.type) === wanted),
    );
    if (found.length === 0) throw new AttributeError(AttError.NOT_FOUND);
    return found;
  }

  #find(attributes: Attribute[], pdu: Uint8Array) {
    const attribute = attributes[read_u16(pdu, 1) - 1];
    if (!attribute) throw new AttributeError(AttError.INVALID_HANDLE);
    return attribute;
  }

  async #read(attribute: Attribute) {
    if (attribute.value) return attribute.value;
    if (!attribute.read) throw new AttributeError(AttError.READ_NOT_PERMITTED);
    return attribute.read().catch(rethrow(AttError.READ_NOT_PERMITTED));
  }

  /** As many items of the first one's size as fit. The client asks again for the rest. */
  #list(head: number[], items: number[][]) {
    if (items.length === 0) throw new AttributeError(AttError.NOT_FOUND);
    const pdu = [...head];
    for (const item of items) {
      if (item.length !== items[0]!.length || pdu.length + item.length > this.#mtu) break;
      pdu.push(...item);
    }
    return pdu;
  }
}

/** Browsers report an access their blocklist forbids as a SecurityError. */
function rethrow(forbidden: number) {
  return (error: unknown): never => {
    const { name } = error as Error;
    if (name === "SecurityError") throw new AttributeError(forbidden);
    if (name === "NotSupportedError") throw new AttributeError(AttError.REQUEST_NOT_SUPPORTED);
    throw error;
  };
}
