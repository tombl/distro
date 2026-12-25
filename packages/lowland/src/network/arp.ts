// SPDX-License-Identifier: MIT

import { Bytes, Struct, U16BE, U32BE, U8 } from "../bytes/index.ts";
import type { MacAddress } from "../devices/net.ts";
import { EthernetHeader, EthernetType, Mac } from "./ethernet.ts";
import { GATEWAY_IP } from "./ip.ts";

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

/** What ARP needs from the network that it runs on. */
interface ArpOptions {
  readonly mac_address: MacAddress;
  send(frame: Uint8Array): Promise<void>;
}

/** Tells guests the Ethernet address of the host. */
export function arp_endpoint({ mac_address, send }: ArpOptions) {
  function receive_arp(frame: Uint8Array) {
    if (frame.byteLength < EthernetHeader.size + ArpPacket.size) return;
    const ethernet_header = new EthernetHeader(frame);
    const request = new ArpPacket(frame.subarray(EthernetHeader.size));
    if (
      ethernet_header.type !== EthernetType.ARP ||
      request.hardware_type !== 1 ||
      request.protocol_type !== EthernetType.IPv4 ||
      request.hardware_length !== Mac.size ||
      request.protocol_length !== 4 ||
      request.operation !== 1 ||
      request.target_ip !== GATEWAY_IP
    )
      return;
    const reply = new Bytes(EthernetHeader.size + ArpPacket.size);
    reply.alloc(EthernetHeader).value = {
      destination: request.sender_mac,
      source: [...mac_address],
      type: EthernetType.ARP,
    };
    reply.alloc(ArpPacket).value = {
      hardware_type: 1,
      protocol_type: EthernetType.IPv4,
      hardware_length: Mac.size,
      protocol_length: 4,
      operation: 2,
      sender_mac: [...mac_address],
      sender_ip: GATEWAY_IP,
      target_mac: request.sender_mac,
      target_ip: request.sender_ip,
    };
    void send(reply.array);
  }

  return { receive_arp };
}
