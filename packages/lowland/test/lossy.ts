import { ethernetNetwork, type EthernetNetwork } from "../src/machine/index.ts";

export interface Segment {
  /** The same for both directions of one connection. */
  readonly connection: string;
  readonly to_guest: boolean;
  readonly reset: boolean;
  readonly window: number;
  /** How many bytes of data it holds. */
  readonly length: number;
}

/** What happens to a segment: nothing if undefined. */
export type Fate = "lost" | "repeated" | "late" | undefined;

function parse(frame: Uint8Array, to_guest: boolean): Segment | undefined {
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const ipv4 = view.getUint16(12) === 0x0800;
  if (!ipv4 || view.getUint8(23) !== 6) return;
  const tcp = 14 + (view.getUint8(14) & 15) * 4;
  const ports = [view.getUint16(tcp), view.getUint16(tcp + 2)];
  return {
    connection: ports.sort().join(),
    to_guest,
    reset: (view.getUint8(tcp + 13) & 4) !== 0,
    window: view.getUint16(tcp + 14),
    length: 14 + view.getUint16(16) - tcp - (view.getUint8(tcp + 12) >>> 4) * 4,
  };
}

/** A switch between the host and one guest that does to each TCP segment what `fate` says. */
export function lossy_network(fate: (segment: Segment) => Fate): EthernetNetwork {
  const network = ethernetNetwork();
  let ports = 0;
  return {
    addPort(receive) {
      // The host adds its port first.
      const to_guest = ports++ > 0;
      return network.addPort((frame) => {
        const segment = parse(frame, to_guest);
        const what = segment && fate(segment);
        if (what === "lost") return;
        if (what === "late") return void setTimeout(() => void receive(frame), 50);
        if (what === "repeated") void receive(frame.slice());
        return receive(frame);
      });
    },
    close: () => network.close(),
  };
}
