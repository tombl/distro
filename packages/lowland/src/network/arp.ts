// SPDX-License-Identifier: MIT

import { Bytes, Struct, U16BE, U32BE, U8 } from "../bytes/index.ts";
import type { MacAddress } from "../devices/net.ts";
import { EthernetHeader, EthernetType, Mac } from "./ethernet.ts";
import { ipv4_string, type LinkPeer } from "./ip.ts";

class ArpPacket extends Struct({
  hardware_type: U16BE,
  protocol_type: U16BE,
  hardware_length: U8,
  protocol_length: U8,
  operation: U16BE,
  sender_mac: Mac,
  sender_ip: U32BE,
  target_mac: Mac,
  target_ip: U32BE,
}) {}

const ArpOperation = { REQUEST: 1, REPLY: 2 } as const;
const ARP_RETRY_MS = 1000;
/** Ask for 30 s, as long as TCP does: the guest may still be booting. */
const ARP_ATTEMPTS = 30;

const BROADCAST_MAC: MacAddress = [0xff, 0xff, 0xff, 0xff, 0xff, 0xff];

/** What ARP needs from the host that it runs on. */
interface ArpOptions {
  readonly ip: number;
  readonly mac_address: MacAddress;
  send(frame: Uint8Array): Promise<void>;
}

/** Tells others the Ethernet address of the host, and finds theirs. */
export function arp_endpoint({ ip, mac_address, send }: ArpOptions) {
  const peers = new Map<number, LinkPeer>();
  /** Every `resolve()` that has no answer yet. */
  const waiting = new Set<{ readonly target: number; finish(): void }>();

  function send_arp(operation: number, target_mac: MacAddress, target_ip: number) {
    const frame = new Bytes(EthernetHeader.size + ArpPacket.size);
    frame.alloc(EthernetHeader).value = {
      destination: [...target_mac],
      source: [...mac_address],
      type: EthernetType.ARP,
    };
    frame.alloc(ArpPacket).value = {
      hardware_type: 1,
      protocol_type: EthernetType.IPv4,
      hardware_length: Mac.size,
      protocol_length: 4,
      operation,
      sender_mac: [...mac_address],
      sender_ip: ip,
      target_mac: [...target_mac],
      target_ip,
    };
    void send(frame.array).catch(() => {});
  }

  function receive_arp(frame: Uint8Array, peer: LinkPeer) {
    if (frame.byteLength < EthernetHeader.size + ArpPacket.size) return;
    const packet = new ArpPacket(frame.subarray(EthernetHeader.size));
    if (
      packet.hardware_type !== 1 ||
      packet.protocol_type !== EthernetType.IPv4 ||
      packet.hardware_length !== Mac.size ||
      packet.protocol_length !== 4 ||
      packet.target_ip !== ip
    )
      return;
    const { sender_ip } = packet;
    // Keep only addresses that the host uses: a guest can claim any number.
    const answered = [...waiting].filter(({ target }) => target === sender_ip);
    if (answered.length > 0 || peers.has(sender_ip)) peers.set(sender_ip, peer);
    for (const { finish } of answered) finish();
    if (packet.operation === ArpOperation.REQUEST) {
      send_arp(ArpOperation.REPLY, peer.mac, sender_ip);
    }
  }

  /** Finds who has the address `target`. */
  async function resolve(target: number, signal: AbortSignal): Promise<LinkPeer> {
    for (let attempt = 0; attempt <= ARP_ATTEMPTS; attempt++) {
      signal.throwIfAborted();
      const peer = peers.get(target);
      if (peer) return peer;
      if (attempt === ARP_ATTEMPTS) break;
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          waiting.delete(request);
          signal.removeEventListener("abort", finish);
          resolve();
        };
        const request = { target, finish };
        const timer = setTimeout(finish, ARP_RETRY_MS);
        waiting.add(request);
        signal.addEventListener("abort", finish);
        send_arp(ArpOperation.REQUEST, BROADCAST_MAC, target);
      });
    }
    throw new Error(`${ipv4_string(target)} does not answer`);
  }

  function forget_peers(port: AbortSignal) {
    for (const [address, peer] of peers) {
      if (peer.port === port) peers.delete(address);
    }
  }

  return { receive_arp, resolve, forget_peers };
}
