// SPDX-License-Identifier: MIT

// What a NIC and a network agree on, so that neither needs the other.
// lowland/network exports the types and implements them.

/** A MAC address as six bytes. */
export type MacAddress = readonly [number, number, number, number, number, number];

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

/** Copies an explicit address or generates a locally administered unicast MAC. */
export function device_mac(address?: MacAddress): MacAddress {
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
