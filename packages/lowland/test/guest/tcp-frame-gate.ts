// SPDX-License-Identifier: MIT

// The virtio-net module as the network module sees it in loss tests: every
// export is the real one, except that `ethernetNetwork` returns a switch whose
// ports pass through `gate`. `networking-loss.test.ts` resolves the network
// module's import of virtio/net.ts here, so production code has no hook.
import assert from "node:assert/strict";
import {
  ethernetNetwork as real_ethernet_network,
  type EthernetNetwork,
} from "../../src/machine/virtio/net.ts";

export * from "../../src/machine/virtio/net.ts";

export interface TcpFrame {
  readonly sourcePort: number;
  readonly destinationPort: number;
  readonly sequence: number;
  readonly acknowledgement: number;
  readonly flags: number;
  readonly window: number;
  readonly payload: Uint8Array;
}

function parse_tcp_frame(frame: Uint8Array): TcpFrame | undefined {
  if (frame.byteLength < 14 + 20 + 20) return;
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  if (view.getUint16(12) !== 0x0800) return;
  const ip = 14;
  const ip_length = (view.getUint8(ip) & 0x0f) * 4;
  if (ip_length < 20 || view.getUint8(ip + 9) !== 6) return;
  const tcp = ip + ip_length;
  if (tcp + 20 > frame.byteLength) return;
  const tcp_length = (view.getUint8(tcp + 12) >>> 4) * 4;
  const end = ip + view.getUint16(ip + 2);
  if (tcp_length < 20 || tcp + tcp_length > end || end > frame.byteLength) return;
  return {
    sourcePort: view.getUint16(tcp),
    destinationPort: view.getUint16(tcp + 2),
    sequence: view.getUint32(tcp + 4),
    acknowledgement: view.getUint32(tcp + 8),
    flags: view.getUint8(tcp + 13),
    window: view.getUint16(tcp + 14),
    payload: frame.slice(tcp + tcp_length, end),
  };
}

/** Drop one chosen frame at the same switch boundary used by production. */
export class TcpFrameGate {
  readonly frames: TcpFrame[] = [];
  readonly dropped: TcpFrame[] = [];
  private rule?: (frame: TcpFrame) => boolean;

  wrap(ethernet: EthernetNetwork): EthernetNetwork {
    return {
      addPort: (receive) => {
        const port = ethernet.addPort(receive);
        return {
          send: async (frame) => {
            const tcp = parse_tcp_frame(frame);
            if (tcp) this.frames.push(tcp);
            if (tcp && this.rule?.(tcp)) {
              this.dropped.push(tcp);
              return;
            }
            await port.send(frame);
          },
          close: () => port.close(),
        };
      },
      close: () => ethernet.close(),
    };
  }

  reset() {
    assert.equal(this.rule, undefined, "previous frame-drop rule was not exercised");
    this.frames.length = 0;
    this.dropped.length = 0;
  }

  dropNext(rule: (frame: TcpFrame) => boolean) {
    assert.equal(this.rule, undefined, "a frame-drop rule is already active");
    this.rule = (frame) => {
      if (!rule(frame)) return false;
      this.rule = undefined;
      return true;
    };
  }

  dropUntil(rule: (frame: TcpFrame) => boolean, until: (frame: TcpFrame) => boolean) {
    assert.equal(this.rule, undefined, "a frame-drop rule is already active");
    this.rule = (frame) => {
      if (!until(frame)) return rule(frame);
      this.rule = undefined;
      return false;
    };
  }
}

export const gate = new TcpFrameGate();

export function ethernetNetwork(): EthernetNetwork {
  return gate.wrap(real_ethernet_network());
}
