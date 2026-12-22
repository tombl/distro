// SPDX-License-Identifier: MIT

import { FixedArray, Struct, U16BE, U8 } from "../bytes/index.ts";

export const Mac = FixedArray(U8, 6);

export class EthernetHeader extends Struct({
  destination: Mac,
  source: Mac,
  type: U16BE,
}) {}

/** A MAC address as six bytes. */
export type MacAddress = readonly [number, number, number, number, number, number];

/** Copies an explicit address or generates a locally administered unicast MAC. */
export function deviceMac(address?: MacAddress): MacAddress {
  if (address !== undefined) {
    if (
      address.length !== 6 ||
      !address.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)
    ) {
      throw new TypeError("invalid MAC address");
    }
    return [...address];
  }
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  bytes[0] = (bytes[0]! & 0xfc) | 0x02;
  return Array.from(bytes) as unknown as MacAddress;
}

/**
 * One port on an Ethernet switch. Frames addressed to the port arrive at
 * the handler given to `addPort`.
 */
export interface EthernetPort {
  /**
   * Injects a frame into the switch. A frame for one known recipient settles
   * once that recipient's handler accepts it, so awaiting `send` applies the
   * recipient's backpressure. Flooded frames do not wait.
   */
  send(frame: Uint8Array): Promise<void>;
  /**
   * Removes the port from the switch. The signal its frames carried to other
   * ports aborts before this returns.
   */
  close(): void;
}

/** A learning Ethernet switch, created by `ethernetNetwork`. */
export interface EthernetNetwork extends Disposable {
  /**
   * Adds a port. Frames addressed to it arrive at `receive`, which may return
   * a promise to hold back unicast senders until it can take more. `source`
   * identifies the sending port: it is the same signal for every frame from
   * that port, and aborts synchronously when that port or the network closes,
   * so a receiver can drop state it keeps per sender.
   */
  addPort(
    receive: (frame: Uint8Array, source: AbortSignal) => void | PromiseLike<void>,
  ): EthernetPort;
  /** Closes every port, aborting each port's signal. */
  close(): void;
}

interface SwitchPort {
  receive(frame: Uint8Array, source: AbortSignal): void | PromiseLike<void>;
  readonly lifetime: AbortController;
}

// A 48-bit address fits exactly in a number. Read it straight out of the
// frame so forwarding doesn't have to allocate arrays or format strings.
export function mac_key(bytes: ArrayLike<number>, offset = 0) {
  let key = 0;
  for (let i = 0; i < 6; i++) key = key * 256 + bytes[offset + i]!;
  return key;
}

async function flood_copy(recipient: SwitchPort, frame: Uint8Array, source: AbortSignal) {
  try {
    await recipient.receive(frame.slice(), source);
  } catch {
    // A port can throw or reject. Only its own copy is lost.
  }
}

/** A small learning Ethernet switch. Unknown and multicast frames are flooded. */
export function ethernetNetwork(): EthernetNetwork {
  const ports = new Set<SwitchPort>();
  const learned = new Map<number, SwitchPort>();
  let closed = false;

  function addPort(
    receive: (frame: Uint8Array, source: AbortSignal) => void | PromiseLike<void>,
  ): EthernetPort {
    if (closed) throw new Error("cannot add a port to a closed Ethernet network");
    const port: SwitchPort = { receive, lifetime: new AbortController() };
    const source = port.lifetime.signal;
    ports.add(port);

    return {
      async send(frame) {
        if (closed) return;
        if (source.aborted) throw new Error("cannot send from a closed Ethernet port");
        if (frame.byteLength < EthernetHeader.size) {
          throw new Error("Ethernet frame is shorter than its header");
        }
        learned.set(mac_key(frame, 6), port);
        const multicast = (frame[0]! & 1) !== 0;
        const destination = multicast ? undefined : learned.get(mac_key(frame));
        if (destination) {
          if (destination === port || destination.lifetime.signal.aborted) return;
          await destination.receive(frame.slice(), source);
          return;
        }
        // One stalled port must not hold up a flood to the others.
        for (const recipient of [...ports]) {
          if (recipient !== port) void flood_copy(recipient, frame, source);
        }
      },
      close() {
        if (source.aborted) return;
        ports.delete(port);
        for (const [mac, owner] of learned) {
          if (owner === port) learned.delete(mac);
        }
        port.lifetime.abort();
      },
    };
  }

  function close() {
    if (closed) return;
    closed = true;
    const closing = [...ports];
    ports.clear();
    learned.clear();
    for (const port of closing) port.lifetime.abort();
  }

  return { addPort, close, [Symbol.dispose]: close };
}
