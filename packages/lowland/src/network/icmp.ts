// SPDX-License-Identifier: MIT

import { Struct, U16BE, U8 } from "../bytes/index.ts";
import { checksum } from "./ip.ts";

class IcmpHeader extends Struct({
  type: U8,
  code: U8,
  header_checksum: U16BE,
}) {}

const IcmpType = { ECHO_REPLY: 0, ECHO_REQUEST: 8 } as const;

/** The answer to a ping. All other ICMP has none. */
export function echo_reply(request: Uint8Array) {
  if (request.byteLength < IcmpHeader.size) return;
  const { type, code } = new IcmpHeader(request);
  if (type !== IcmpType.ECHO_REQUEST || code !== 0) return;
  // Over a message that includes its own checksum, a valid one is zero.
  if (checksum(request) !== 0) return;
  // The rest of the message comes back as it is.
  const message = request.slice();
  const reply = new IcmpHeader(message);
  reply.type = IcmpType.ECHO_REPLY;
  reply.header_checksum = 0;
  reply.header_checksum = checksum(message);
  return message;
}
