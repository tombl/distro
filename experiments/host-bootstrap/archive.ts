// SPDX-License-Identifier: MIT
import { inflateRawSync, crc32 } from "node:zlib";

// APK v2 signatures cover compressed members, so keep their exact boundaries.
export function members(bytes: Buffer) {
  const result = [];
  let pos = 0;
  while (pos < bytes.length) {
    const start = pos;
    if (bytes.readUIntLE(pos, 3) !== 0x088b1f) throw Error("expected gzip");
    const flags = bytes[pos + 3]!;
    if (flags & 0xe2) throw Error("unsupported gzip flags");
    pos += 10;
    if (flags & 4) pos += 2 + bytes.readUInt16LE(pos);
    for (const bit of [8, 16])
      if (flags & bit) {
        pos = bytes.indexOf(0, pos) + 1;
        if (!pos) throw Error("unterminated gzip header");
      }
    const inflated = inflateRawSync(bytes.subarray(pos), {
      info: true,
      maxOutputLength: 512 << 20,
    }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
    const data = inflated.buffer;
    pos += inflated.engine.bytesWritten;
    if (bytes.readUInt32LE(pos) !== crc32(data) || bytes.readUInt32LE(pos + 4) !== data.length)
      throw Error("bad gzip trailer");
    pos += 8;
    result.push({ data, raw: bytes.subarray(start, pos) });
  }
  return result;
}

export function* tar(data: Buffer) {
  let pax = new Map<string, string>();
  for (let pos = 0; pos < data.length;) {
    const header = data.subarray(pos, pos + 512);
    if (header.length !== 512) throw Error("short tar header");
    if (header.every((x) => x === 0)) return;
    const field = (start: number, len: number) =>
      header.toString("utf8", start, start + len).split("\0")[0]!;
    const octal = (start: number, len: number) => Number.parseInt(field(start, len), 8);
    const sum = header.reduce((s, b, i) => s + (i >= 148 && i < 156 ? 32 : b), 0);
    if (octal(148, 8) !== sum) throw Error("bad tar header");
    const size = octal(124, 12);
    const type = field(156, 1) || "0";
    pos += 512;
    if (!(size >= 0 && pos + size <= data.length)) throw Error("bad tar size");
    const body = data.subarray(pos, pos + size);
    pos += Math.ceil(size / 512) * 512;
    if (type === "x") {
      for (let i = 0; i < body.length;) {
        const space = body.indexOf(32, i);
        const end = i + Number(body.toString("ascii", i, space));
        const eq = body.indexOf(61, space);
        if (!(space > i && eq > space && eq < end && end <= body.length))
          throw Error("invalid pax record");
        pax.set(body.toString("utf8", space + 1, eq), body.toString("utf8", eq + 1, end - 1));
        i = end;
      }
      continue;
    }
    const prefix = field(345, 155);
    const name = pax.get("path") ?? (prefix ? prefix + "/" : "") + field(0, 100);
    const target = pax.get("linkpath") ?? field(157, 100);
    yield { name, type, mode: octal(100, 8) & 0o7777, target, body };
    pax = new Map();
  }
}
