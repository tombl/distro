// SPDX-License-Identifier: MIT

import { checksum } from "./checksum.ts";

const ETHERNET_HEADER_SIZE = 14;
const IPV6_HEADER_SIZE = 40;
const VLAN_TYPES = [0x8100, 0x88a8];
const FIN_PSH = 0x09;
const CWR = 0x80;

/**
 * Cuts a large TCP frame, over IPv4 or IPv6, into ordinary ones carrying `segment_size` bytes
 * each, as Linux does for a NIC without TCP segmentation offload. The large
 * frame's own checksums are ignored, and every result's are complete.
 */
export function* tcp_segments(frame: Uint8Array, segment_size: number): Generator<Uint8Array> {
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  let ip = ETHERNET_HEADER_SIZE;
  while (VLAN_TYPES.includes(view.getUint16(ip - 2))) ip += 4;
  const ipv6 = view.getUint8(ip) >>> 4 === 6;
  const tcp = ip + (ipv6 ? IPV6_HEADER_SIZE : (view.getUint8(ip) & 0x0f) * 4);
  const data = tcp + (view.getUint8(tcp + 12) >>> 4) * 4;
  const addresses: [number, number] = ipv6 ? [ip + 8, ip + 40] : [ip + 12, ip + 20];
  const identification = view.getUint16(ip + 4);
  const sequence = view.getUint32(tcp + 4);
  const flags = view.getUint8(tcp + 13);

  for (let start = data, index = 0; start < frame.byteLength; start += segment_size, index++) {
    const payload = frame.subarray(start, start + segment_size);
    const segment = new Uint8Array(data + payload.byteLength);
    segment.set(frame.subarray(0, data));
    segment.set(payload, data);
    const header = new DataView(segment.buffer);

    if (ipv6) header.setUint16(ip + 4, segment.byteLength - tcp);
    else {
      header.setUint16(ip + 2, segment.byteLength - ip);
      header.setUint16(ip + 4, identification + index);
      header.setUint16(ip + 10, 0);
      header.setUint16(ip + 10, checksum(segment.subarray(ip, tcp)));
    }

    header.setUint32(tcp + 4, sequence + start - data);
    const last = start + segment_size >= frame.byteLength;
    header.setUint8(tcp + 13, flags & ~(last ? 0 : FIN_PSH) & ~(index === 0 ? 0 : CWR));
    header.setUint16(tcp + 16, 0);
    const length = segment.byteLength - tcp;
    const pseudo_header = Uint8Array.of(
      ...segment.subarray(...addresses),
      0,
      6,
      length >>> 8,
      length & 0xff,
    );
    header.setUint16(tcp + 16, checksum(pseudo_header, segment.subarray(tcp)));
    yield segment;
  }
}
