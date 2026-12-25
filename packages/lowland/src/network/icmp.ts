// SPDX-License-Identifier: MIT

import { checksum } from "../internal/checksum.ts";
import { Struct, U16BE, U8 } from "../bytes/index.ts";
import { IpProtocol, type IpLayer, type IpPacket } from "./inet.ts";

class IcmpHeader extends Struct({
  type: U8,
  code: U8,
  header_checksum: U16BE,
}) {}

const IcmpType = { ECHO_REPLY: 0, ECHO_REQUEST: 8 } as const;
/** The header, then an identifier and a sequence number for the sender's use. */
const ECHO_HEADER_SIZE = 8;

/** Answers a ping to the host's own address and ignores all other ICMP. */
export function answer_echo(ip: IpLayer<number>, packet: IpPacket<number>) {
  if (!packet.local || packet.broadcast || packet.payload.byteLength < ECHO_HEADER_SIZE) return;
  const request = new IcmpHeader(packet.payload);
  if (request.type !== IcmpType.ECHO_REQUEST || request.code !== 0) return;
  // Over a message that includes its own checksum, a valid sum is zero.
  if (checksum(packet.payload) !== 0) return;
  // A reply is the request with another type.
  const message = packet.payload.slice();
  const reply = new IcmpHeader(message);
  reply.type = IcmpType.ECHO_REPLY;
  reply.header_checksum = 0;
  reply.header_checksum = checksum(message);
  void ip.send(packet.mac, ip.address, packet.source, IpProtocol.ICMP, message).catch(() => {});
}
